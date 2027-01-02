import { AGENT_PRESET_AVATAR_CSS } from './agent-preset-enhancer.js'
import { EXPLORE_MORE_PIN_CSS } from './nav-rail-pins.js'

export const STYLES_ID = 'omnimux-hub-styles'

/** Deep-sea school + caustic shafts (offline SVG, 1:1 with the locked poster). */
const LOGIN_GATE_SEA_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 348 520" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="w" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e0b3a"/><stop offset="42%" stop-color="#4c1d95"/><stop offset="100%" stop-color="#0f172a"/></linearGradient><radialGradient id="c" cx="50%" cy="10%" r="72%"><stop offset="0%" stop-color="#fae8ff" stop-opacity=".55"/><stop offset="38%" stop-color="#c084fc" stop-opacity=".22"/><stop offset="100%" stop-color="#1e0b3a" stop-opacity="0"/></radialGradient><linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fae8ff" stop-opacity=".32"/><stop offset="100%" stop-color="#fae8ff" stop-opacity="0"/></linearGradient><radialGradient id="j" cx="50%" cy="40%" r="55%"><stop offset="0%" stop-color="#fce7f3" stop-opacity=".85"/><stop offset="55%" stop-color="#e879f9" stop-opacity=".4"/><stop offset="100%" stop-color="#6d28d9" stop-opacity="0"/></radialGradient></defs><rect width="348" height="520" fill="url(#w)"/><rect width="348" height="520" fill="url(#c)"/><g opacity=".75"><polygon points="174,-12 208,520 142,520" fill="url(#r)"/><polygon points="88,-24 72,520 28,520" fill="url(#r)" opacity=".55"/><polygon points="268,-18 312,520 262,520" fill="url(#r)" opacity=".5"/></g><g fill="#f5d0fe" opacity=".38"><circle cx="36" cy="72" r="1.2"/><circle cx="92" cy="128" r=".9"/><circle cx="148" cy="64" r="1.1"/><circle cx="210" cy="96" r=".8"/><circle cx="268" cy="58" r="1"/><circle cx="48" cy="190" r=".7"/><circle cx="310" cy="170" r=".9"/><circle cx="180" cy="150" r=".6"/><circle cx="24" cy="260" r=".8"/><circle cx="300" cy="240" r="1"/><circle cx="120" cy="300" r=".7"/><circle cx="240" cy="280" r=".8"/></g><ellipse cx="64" cy="86" rx="30" ry="34" fill="url(#j)" opacity=".5"/><ellipse cx="292" cy="124" rx="22" ry="26" fill="url(#j)" opacity=".38"/><g fill="#e9d5ff"><g opacity=".62" transform="translate(42 188) rotate(-22)"><ellipse cx="0" cy="0" rx="8" ry="2.5"/><polygon points="7 0 13.5 -3.1 13.5 3.1"/></g><g opacity=".5" transform="translate(68 206) rotate(-16)"><ellipse cx="0" cy="0" rx="6.5" ry="2.1"/><polygon points="5.5 0 11 -2.6 11 2.6"/></g><g opacity=".55" transform="translate(54 224) rotate(-28)"><ellipse cx="0" cy="0" rx="7.2" ry="2.3"/><polygon points="6.2 0 12 -2.8 12 2.8"/></g><g opacity=".42" transform="translate(96 198) rotate(-10)"><ellipse cx="0" cy="0" rx="5.8" ry="1.9"/><polygon points="5 0 10 -2.2 10 2.2"/></g><g opacity=".48" transform="translate(84 236) rotate(-20)"><ellipse cx="0" cy="0" rx="6.2" ry="2"/><polygon points="5.4 0 10.6 -2.4 10.6 2.4"/></g><g opacity=".4" transform="translate(118 218) rotate(-8)"><ellipse cx="0" cy="0" rx="5.4" ry="1.8"/><polygon points="4.6 0 9.4 -2.1 9.4 2.1"/></g><g opacity=".46" transform="translate(246 250) rotate(18)"><ellipse cx="0" cy="0" rx="7" ry="2.2"/><polygon points="-7 0 -13.2 -2.8 -13.2 2.8"/></g><g opacity=".36" transform="translate(272 268) rotate(24)"><ellipse cx="0" cy="0" rx="5.6" ry="1.8"/><polygon points="-5 0 -10.4 -2.2 -10.4 2.2"/></g><g opacity=".4" transform="translate(228 272) rotate(12)"><ellipse cx="0" cy="0" rx="6.4" ry="2"/><polygon points="-5.6 0 -11.2 -2.5 -11.2 2.5"/></g></g></svg>'
const LOGIN_GATE_SEA_URI = `url("data:image/svg+xml,${encodeURIComponent(LOGIN_GATE_SEA_SVG)}")`

/** Translucent glowing moon-jellyfish, matching the locked poster subject. */
const LOGIN_GATE_JELLY_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 280" preserveAspectRatio="xMidYMid meet"><defs><radialGradient id="bell" cx="50%" cy="36%" r="58%"><stop offset="0%" stop-color="#fff7fb" stop-opacity=".96"/><stop offset="22%" stop-color="#f9a8d4" stop-opacity=".82"/><stop offset="52%" stop-color="#d8b4fe" stop-opacity=".55"/><stop offset="78%" stop-color="#a855f7" stop-opacity=".22"/><stop offset="100%" stop-color="#6d28d9" stop-opacity="0"/></radialGradient><radialGradient id="core" cx="48%" cy="40%" r="28%"><stop offset="0%" stop-color="#ffffff" stop-opacity=".95"/><stop offset="100%" stop-color="#f472b6" stop-opacity="0"/></radialGradient><linearGradient id="tent" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fce7f3" stop-opacity=".9"/><stop offset="100%" stop-color="#7c3aed" stop-opacity="0"/></linearGradient><filter id="soft" x="-25%" y="-25%" width="150%" height="170%"><feGaussianBlur stdDeviation="1.8"/></filter></defs><g fill="none" stroke="url(#tent)" stroke-linecap="round" filter="url(#soft)" opacity=".9"><path stroke-width="2.4" d="M108 128 C96 168 86 204 78 252"/><path stroke-width="2.1" d="M122 132 C112 176 116 214 108 258"/><path stroke-width="2.6" d="M140 134 C138 180 146 220 142 262"/><path stroke-width="2.2" d="M156 132 C164 176 158 216 168 258"/><path stroke-width="2.5" d="M172 128 C186 170 190 208 198 250"/><path stroke-width="1.7" d="M114 130 C104 178 98 216 94 256"/><path stroke-width="1.8" d="M166 130 C176 178 184 214 190 254"/><path stroke-width="1.5" d="M132 134 C126 186 130 222 124 260"/></g><g fill="#fbcfe8" opacity=".38" filter="url(#soft)"><ellipse cx="140" cy="152" rx="16" ry="40"/><ellipse cx="124" cy="156" rx="10" ry="32"/><ellipse cx="156" cy="156" rx="10" ry="32"/></g><ellipse cx="140" cy="108" rx="86" ry="74" fill="url(#bell)"/><ellipse cx="138" cy="98" rx="46" ry="34" fill="url(#core)"/><path d="M64 116 Q140 162 216 116" fill="none" stroke="#fce7f3" stroke-width="2.2" opacity=".55"/><path d="M78 108 Q140 96 202 108" fill="none" stroke="#ffffff" stroke-width="1.4" opacity=".4"/><ellipse cx="118" cy="92" rx="10" ry="6" fill="#ffffff" opacity=".28"/></svg>'
const LOGIN_GATE_JELLY_URI = `url("data:image/svg+xml,${encodeURIComponent(LOGIN_GATE_JELLY_SVG)}")`

export const HUB_CSS = `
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
.omnimux-reference-storage-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; margin: 16px 0; }
.omnimux-reference-storage-error { color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-primary)); }
@media (max-width: 640px) { .omnimux-reference-storage-fields { grid-template-columns: minmax(0, 1fr); } }
.omnimux-ffmpeg-row-value { flex: 1 1 200px; min-width: 0; text-align: right; font-size: 13px; line-height: 1.45; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.omnimux-ffmpeg-status--ready { color: var(--dsw-alias-state-success-primary); font-weight: 500; }
.omnimux-ffmpeg-status--missing { color: var(--dsw-alias-state-warn-label); font-weight: 500; }
.omnimux-ffmpeg-status--error { color: var(--dsw-alias-state-error-primary); font-weight: 500; }
.omnimux-ffmpeg-status--detecting { color: var(--dsw-alias-label-secondary); font-weight: 500; }
.omnimux-ffmpeg-mono { font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--dsw-alias-label-secondary); }
.omnimux-ffmpeg-field { display: flex; flex-direction: column; gap: 6px; }
.omnimux-ffmpeg-input-row { display: flex; align-items: center; gap: 8px; }
.omnimux-ffmpeg-input-main { flex: 1 1 auto; min-width: 0; }
.omnimux-ffmpeg-install { padding: 10px 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-3); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.45; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.omnimux-ffmpeg-feedback { min-height: 20px; margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-tertiary); }
.omnimux-ffmpeg-feedback--error { color: var(--dsw-alias-state-error-primary); }
.omnimux-ffmpeg-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; }
.omnimux-ffmpeg-actions__secondary { display: flex; flex-wrap: wrap; gap: 8px; }
@media (max-width: 640px) {
  .omnimux-ffmpeg-row-value { text-align: left; }
  .omnimux-ffmpeg-input-row { flex-direction: column; align-items: stretch; }
  .omnimux-ffmpeg-actions { flex-direction: column; align-items: stretch; }
  .omnimux-ffmpeg-actions__secondary { flex-direction: column; }
}

/* ── OmniMux 原生蓝色元素中性化重构 (精准覆盖原生蓝色，保留 DSH 原生黑白底色与层次) ── */
:root,
body {
  /* DeepSeek 蓝系列全面中性化 (浅色模式复用原生深色中性灰阶) */
  --dsw-static-deepseek-50: var(--dsw-static-neutral-bluish-50);
  --dsw-static-deepseek-100: var(--dsw-static-neutral-bluish-100);
  --dsw-static-deepseek-200: var(--dsw-static-neutral-bluish-200);
  --dsw-static-deepseek-300: var(--dsw-static-neutral-bluish-300);
  --dsw-static-deepseek-400: var(--dsw-static-neutral-bluish-600);
  --dsw-static-deepseek-450: var(--dsw-static-neutral-bluish-700);
  --dsw-static-deepseek-500: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-deepseek-600: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-deepseek-700-delete: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-deepseek-800: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-deepseek-900: var(--dsw-static-neutral-bluish-1000);

  /* 常规蓝色系列全面中性化 */
  --dsw-static-blue-50: var(--dsw-static-neutral-bluish-50);
  --dsw-static-blue-50p: var(--dsw-static-neutral-bluish-50);
  --dsw-static-blue-75: var(--dsw-static-neutral-bluish-75);
  --dsw-static-blue-100: var(--dsw-static-neutral-bluish-100);
  --dsw-static-blue-300: var(--dsw-static-neutral-bluish-300);
  --dsw-static-blue-400: var(--dsw-static-neutral-bluish-600);
  --dsw-static-blue-450: var(--dsw-static-neutral-bluish-700);
  --dsw-static-blue-500: var(--dsw-static-neutral-bluish-800);
  --dsw-static-blue-600: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-blue-800: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-blue-900: var(--dsw-static-neutral-bluish-1000);
  --dsw-static-blue-950: var(--dsw-static-neutral-bluish-1000);

  /* 消除原生蓝色语义关联 */
  --dsw-alias-brand-primary-new-colorprimary-new-color: var(--dsw-alias-label-primary);
  --dsw-alias-button-info-fill: var(--dsw-alias-label-primary);
  --dsw-alias-button-info-hover: var(--dsw-alias-interactive-bg-hover);
  --dsw-alias-state-business-primary: var(--dsw-alias-label-primary);
  --dsw-alias-state-business-tertiary: var(--dsw-alias-bg-layer-2);
  --dsw-alias-label-primary-bluish: var(--dsw-alias-label-primary);
  --dsw-alias-primary: var(--dsw-alias-label-primary);
  --dsw-alias-primary-hover: var(--dsw-alias-interactive-bg-hover);
  --dsw-alias-brand: var(--dsw-alias-label-primary);
  --dsw-alias-brand-primary: var(--dsw-alias-label-primary);
  --dsw-alias-brand-accent: var(--dsw-alias-label-primary);
  --dsw-alias-accent-primary: var(--dsw-alias-label-primary);
  --dsw-alias-state-publishing: var(--dsw-alias-label-primary);
  --dsw-alias-link: var(--dsw-alias-label-primary);
  --wb-accent: var(--dsw-alias-label-primary);
  --dsw-specific-bubble-highlight: var(--dsw-alias-bg-layer-2);
  --dsw-specific-bubble: var(--dsw-alias-bg-layer-1);
  --dsw-specific-sidebar-nav-item-active-accent: var(--dsw-alias-bg-layer-2);
}

body[data-ds-dark-theme] {
  /* DeepSeek 蓝系列全面中性化 (深色模式复用原生高质感浅色灰阶与纯白) */
  --dsw-static-deepseek-50: var(--dsw-static-neutral-bluish-850);
  --dsw-static-deepseek-100: var(--dsw-static-neutral-bluish-800);
  --dsw-static-deepseek-200: var(--dsw-static-neutral-bluish-750);
  --dsw-static-deepseek-300: var(--dsw-static-neutral-bluish-600);
  --dsw-static-deepseek-400: var(--dsw-static-neutral-bluish-300);
  --dsw-static-deepseek-450: var(--dsw-static-neutral-bluish-100);
  --dsw-static-deepseek-500: var(--dsw-static-neutral-bluish-00);
  --dsw-static-deepseek-600: var(--dsw-static-neutral-bluish-00);
  --dsw-static-deepseek-700-delete: var(--dsw-static-neutral-bluish-100);
  --dsw-static-deepseek-800: var(--dsw-static-neutral-bluish-850);
  --dsw-static-deepseek-900: var(--dsw-static-neutral-bluish-900);

  /* 常规蓝色系列全面中性化 */
  --dsw-static-blue-50: var(--dsw-static-neutral-bluish-850);
  --dsw-static-blue-50p: var(--dsw-static-neutral-bluish-850);
  --dsw-static-blue-75: var(--dsw-static-neutral-bluish-800);
  --dsw-static-blue-100: var(--dsw-static-neutral-bluish-800);
  --dsw-static-blue-300: var(--dsw-static-neutral-bluish-600);
  --dsw-static-blue-400: var(--dsw-static-neutral-bluish-300);
  --dsw-static-blue-450: var(--dsw-static-neutral-bluish-100);
  --dsw-static-blue-500: var(--dsw-static-neutral-bluish-50);
  --dsw-static-blue-600: var(--dsw-static-neutral-bluish-00);
  --dsw-static-blue-800: var(--dsw-static-neutral-bluish-100);
  --dsw-static-blue-900: var(--dsw-static-neutral-bluish-200);
  --dsw-static-blue-950: var(--dsw-static-neutral-bluish-300);

  /* 消除原生蓝色语义关联 */
  --dsw-alias-brand-primary-new-colorprimary-new-color: var(--dsw-alias-label-primary);
  --dsw-alias-button-info-fill: var(--dsw-alias-label-primary);
  --dsw-alias-button-info-hover: var(--dsw-alias-interactive-bg-hover);
  --dsw-alias-state-business-primary: var(--dsw-alias-label-primary);
  --dsw-alias-state-business-tertiary: var(--dsw-alias-bg-layer-2);
  --dsw-alias-label-primary-bluish: var(--dsw-alias-label-primary);
  --dsw-alias-primary: var(--dsw-alias-label-primary);
  --dsw-alias-primary-hover: var(--dsw-alias-interactive-bg-hover);
  --dsw-alias-brand: var(--dsw-alias-label-primary);
  --dsw-alias-brand-primary: var(--dsw-alias-label-primary);
  --dsw-alias-brand-accent: var(--dsw-alias-label-primary);
  --dsw-alias-accent-primary: var(--dsw-alias-label-primary);
  --dsw-alias-state-publishing: var(--dsw-alias-label-primary);
  --dsw-alias-link: var(--dsw-alias-label-primary);
  --wb-accent: var(--dsw-alias-label-primary);
  --dsw-specific-bubble-highlight: var(--dsw-alias-bg-layer-2);
  --dsw-specific-bubble: var(--dsw-alias-bg-layer-1);
  --dsw-specific-sidebar-nav-item-active-accent: var(--dsw-alias-bg-layer-2);
}

/* 3. DSH 原生特异组件黑白化 */
/* 会话中思考/回复流光动画：由原先的蓝光转变为高质感金属银白流光 */
.turnStatus,
[class*="turnStatus"] {
  background: linear-gradient(
    90deg,
    var(--dsw-alias-label-secondary) 0%,
    var(--dsw-alias-label-secondary) 40%,
    var(--dsw-alias-label-primary) 50%,
    var(--dsw-alias-label-secondary) 60%,
    var(--dsw-alias-label-secondary) 100%
  ) !important;
  background-position: 100% 0 !important;
  background-size: 250% 100% !important;
  -webkit-background-clip: text !important;
  -webkit-text-fill-color: transparent !important;
}

/* 进行中状态指示点：纯净高亮白呼吸光 */
[class*="StateDot"],
[class*="stateDot"],
.dsh-state-ongoing {
  --dsh-state-ongoing: var(--dsw-alias-label-primary) !important;
}

/* 上下文容量计量条：黑白灰高对比 */
[class*="ContextMeter"],
[class*="contextMeter"],
.context-meter-fill {
  --meter-tint: var(--dsw-alias-label-secondary) !important;
}

/* 全局文字选区与 Focus Ring：去除浏览器默认蓝 */
::selection {
  background: var(--dsw-alias-label-primary) !important;
  color: var(--dsw-alias-bg-base) !important;
}

:focus-visible {
  outline: 1px solid var(--dsw-alias-border-l3) !important;
  outline-offset: 1px;
}

/* ── 复合输入控件内部不叠加原生 outline（防「双重边框」） ──
   dsh-ui-kit 的 InputField / SearchField 由外层容器绘制圆角边框与 :focus-within
   聚焦环，内部原生 input 若再吃到上面的 :focus-visible（带 !important，权重高于
   Kit 自身的 .input{outline:none}），就会在圆角框里多出一个直角框。
   聚焦可见性由外层容器保留（边框高亮 + box-shadow），键盘可达性不受影响。
   选择器权重 0,2,1 > 0,1,0 且同为 !important，故可稳定胜出。 */
[class*="InputField-control"] input:focus,
[class*="InputField-control"] input:focus-visible,
[class*="SearchField-root"] input:focus,
[class*="SearchField-root"] input:focus-visible {
  outline: none !important;
  outline-offset: 0 !important;
}

[data-composer-card][data-omnimux-clip-focus]:focus-within {
  outline: 1px solid var(--dsw-alias-brand-primary);
  outline-offset: 2px;
}

/* ── 发送/停止按钮 黑白主题高对比反色重构（根除官方写死白字导致的白底白字失真） ── */
/* 浅色模式 */
[class*="InputBar"] [class*="trailing"] button[class*="primary"],
[data-composer-card] [class*="trailing"] button[class*="primary"] {
  background: var(--dsw-specific-selector, rgba(0, 0, 0, 0.06)) !important;
  color: var(--dsw-alias-label-secondary, #71717a) !important;
  opacity: 1 !important;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
}

[class*="InputBar"] [class*="trailing"] button[class*="primary"]:not(:disabled),
[data-composer-card] [class*="trailing"] button[class*="primary"]:not(:disabled) {
  background: var(--dsw-alias-label-primary, #000000) !important;
  color: var(--dsw-alias-bg-base, #ffffff) !important;
}

[class*="InputBar"] [class*="trailing"] button[class*="primary"]:not(:disabled):hover,
[data-composer-card] [class*="trailing"] button[class*="primary"]:not(:disabled):hover {
  background: var(--dsw-alias-label-secondary, #27272a) !important;
}

/* 深色模式 */
body[data-ds-dark-theme] [class*="InputBar"] [class*="trailing"] button[class*="primary"],
body[data-ds-dark-theme] [data-composer-card] [class*="trailing"] button[class*="primary"] {
  background: var(--dsw-specific-selector, rgba(255, 255, 255, 0.08)) !important;
  color: var(--dsw-alias-label-secondary, #a1a1aa) !important;
  opacity: 1 !important;
}

body[data-ds-dark-theme] [class*="InputBar"] [class*="trailing"] button[class*="primary"]:not(:disabled),
body[data-ds-dark-theme] [data-composer-card] [class*="trailing"] button[class*="primary"]:not(:disabled) {
  background: var(--dsw-alias-label-primary, #ffffff) !important;
  color: var(--dsw-alias-bg-base, #000000) !important;
}

body[data-ds-dark-theme] [class*="InputBar"] [class*="trailing"] button[class*="primary"]:not(:disabled):hover,
body[data-ds-dark-theme] [data-composer-card] [class*="trailing"] button[class*="primary"]:not(:disabled):hover {
  background: var(--dsw-alias-label-secondary, #e4e4e7) !important;
}

/* Accounts and Inspiration already inset their entire content root by 20px. */
:is(.omnimux-assets-stage, .omnimux-products-stage,
    .omnimux-analytics-stage, .omnimux-workflow-library-page)
  > [role="separator"][aria-orientation="horizontal"],
.omnimux-products-list-view > [role="separator"][aria-orientation="horizontal"] {
  width: auto;
  margin-inline: 20px;
}
.omnimux-analytics-stage > .omnimux-analytics-stage-filter {
  margin-inline: 20px;
  padding-inline: 0;
}
@media (max-width: 720px) {
  .omnimux-workflow-library-page > [role="separator"][aria-orientation="horizontal"] {
    margin-inline: 12px;
  }
}
.omnimux-apps-stage {
  position: fixed;
  z-index: 200;
  top: var(--stage-top);
  left: var(--stage-left);
  width: var(--stage-width);
  height: var(--stage-height);
  /* The measured conversation box can be taller than the remaining viewport;
     clamping to (viewport bottom - stage top) keeps the whole stage on screen so
     the inner body becomes the single scroll container instead of spilling the
     last cards below the window with no reachable scrollbar. */
  max-height: calc(100vh - var(--stage-top) - var(--omnimux-apps-stage-bottom-gap, 0px));
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base, #111);
  color: var(--dsw-alias-label-primary, inherit);
  overflow: hidden;
  pointer-events: auto;
}
.omnimux-apps-stage[data-visible="false"] {
  display: none;
  pointer-events: none;
}
.omnimux-apps-stage-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
}

/* ── OmniMux universal login gate (1:1 with docs/prototypes/omnimux-login-gate-modal.html) ── */
.omnimux-login-gate-backdrop,
.omnimux-login-gate-backdrop *,
.omnimux-login-gate-dialog,
.omnimux-login-gate-dialog * {
  box-sizing: border-box;
}
.omnimux-login-gate-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.75));
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  animation: omnimux-backdrop-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-login-gate-dialog {
  /* Locked dark-card CTA: solid white on the deep-sea poster, never ghost-hover tokens. */
  --login-gate-cta-bg: #ffffff;
  --login-gate-cta-text: #09090b; /* --dsw- */
  --login-gate-cta-hover: #f4f4f5; /* --dsw- */
  --login-gate-cta-active: #e4e4e7; /* --dsw- */
  position: relative;
  width: 820px;
  height: 520px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  display: flex;
  overflow: hidden;
  border-radius: 20px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.1));
  box-shadow:
    0 24px 64px -12px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.75)),
    0 0 40px color-mix(in srgb, var(--dsw-alias-brand-primary, #7c3aed) 18%, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  animation: omnimux-dialog-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
body:not([data-ds-dark-theme]) .omnimux-login-gate-dialog {
  --login-gate-cta-bg: var(--dsw-alias-button-primary-fill);
  --login-gate-cta-text: var(--dsw-alias-label-primary-foreground);
  --login-gate-cta-hover: var(--dsw-alias-button-primary-hover);
  --login-gate-cta-active: var(--dsw-alias-button-primary-fill);
}
.omnimux-runtime-guide-sheet {
  --login-gate-cta-bg: #ffffff;
  --login-gate-cta-text: #09090b; /* --dsw- */
  --login-gate-cta-hover: #f4f4f5; /* --dsw- */
  --login-gate-cta-active: #e4e4e7; /* --dsw- */
  position: relative;
  width: min(1080px, calc(100vw - 48px));
  min-height: min(640px, calc(100vh - 48px));
  max-height: calc(100vh - 48px);
  display: grid;
  grid-template-columns: 1fr 1fr;
  overflow: hidden;
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2, #161618);
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.1));
  box-shadow:
    0 24px 64px -12px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.75)),
    0 0 40px color-mix(in srgb, var(--dsw-alias-brand-primary, #7c3aed) 18%, transparent);
  color: var(--dsw-alias-label-primary, inherit);
}
.omnimux-runtime-guide-sheet--single {
  grid-template-columns: minmax(0, 760px);
  justify-content: center;
}
.omnimux-runtime-guide-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 56px 64px;
  overflow-y: auto;
}
.omnimux-runtime-guide-hero {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex: 1;
}
.omnimux-runtime-guide-hero .omnimux-login-gate-headline {
  font-size: 32px;
  letter-spacing: -0.02em;
}
.omnimux-runtime-guide-hero .omnimux-login-gate-cta {
  margin-top: 28px;
}
.omnimux-runtime-guide-alt {
  display: flex;
  gap: 10px;
  align-items: center;
  margin-top: 16px;
}
.omnimux-runtime-guide-alt > button {
  flex: 1;
  height: 40px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.06));
}
.omnimux-runtime-guide-alt > button:hover {
  background: var(--dsw-alias-bg-layer-3, rgba(255, 255, 255, 0.1));
}
.omnimux-runtime-guide-or {
  color: var(--dsw-alias-label-tertiary, rgba(255, 255, 255, 0.45));
  font-size: 13px;
  flex: none;
}
.omnimux-runtime-guide-skip {
  display: flex;
  margin-top: 4px;
}
.omnimux-runtime-guide-skip-button {
  justify-content: flex-start;
  width: 100%;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.omnimux-runtime-guide-skip-button:hover {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}
.omnimux-runtime-guide-step {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
}
.omnimux-runtime-guide-back {
  align-self: flex-start;
}

/* OmniMux Settings: Dual-Tab & Providers layout */
.omnimux-settings-sections {
  display: flex;
  flex-direction: column;
  gap: 28px;
}
.omnimux-settings-savebar {
  position: sticky;
  top: 8px;
  z-index: 8;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px 10px;
  padding: 10px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-panel);
}
.omnimux-settings-savebar__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  corner-shape: round;
  flex: none;
  background: var(--omnimux-accent-solid, var(--dsw-alias-brand-primary));
}
.omnimux-settings-savebar__dot[data-failed="true"] {
  background: var(--dsw-alias-state-error-primary);
}
.omnimux-settings-savebar__label {
  margin-right: auto;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 18px;
}
.omx-runtime-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.omx-segmented-tabs {
  display: flex;
  gap: 2px;
  padding: 3px;
  background: var(--dsw-alias-bg-module-platform);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 9999px;
  corner-shape: round;
}
body[data-ds-dark-theme] .omx-segmented-tabs,
[data-theme="dark"] .omx-segmented-tabs {
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
}
.omx-tab-btn {
  position: relative;
  flex: 1;
  height: 30px;
  border-radius: 9999px;
  corner-shape: round;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  border: 0;
  background: transparent;
}
.omx-tab-btn.active,
.omx-tab-btn.active:hover:not(:disabled):not([aria-disabled="true"]),
.omx-tab-btn.active:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: var(--dsw-elevation-soft);
}
body[data-ds-dark-theme] .omx-tab-btn.active,
body[data-ds-dark-theme] .omx-tab-btn.active:hover:not(:disabled):not([aria-disabled="true"]),
body[data-ds-dark-theme] .omx-tab-btn.active:active:not(:disabled):not([aria-disabled="true"]),
[data-theme="dark"] .omx-tab-btn.active,
[data-theme="dark"] .omx-tab-btn.active:hover:not(:disabled):not([aria-disabled="true"]),
[data-theme="dark"] .omx-tab-btn.active:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--dsw-alias-bg-layer-3);
}
.omx-cloud-banner {
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
  border-radius: 16px;
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-cloud-banner.logged {
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
  border-color: var(--dsw-alias-border-l1);
}
.omx-banner-content {
  min-width: 0;
  flex: 1 1 auto;
}
.omx-banner-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 2px;
}
.omx-cloud-status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  corner-shape: round;
  flex: none;
  background: var(--dsw-alias-border-l3);
}
.omx-cloud-status-dot[data-connected="true"] {
  background: var(--dsw-alias-state-success-primary);
}
.omx-banner-content strong {
  display: block;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-banner-content p {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 18px;
}
.omx-banner-btn {
  flex: none;
}
@media (max-width: 560px) {
  .omx-cloud-banner {
    flex-direction: column;
    align-items: flex-start;
  }
}
.omx-section-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}
.omx-section-title {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.omx-cli-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.omx-cli-card {
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-cli-card:hover {
  border-color: var(--dsw-alias-border-l2);
}
.omx-cli-card.selected {
  border-color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-3);
}
.omx-cli-card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omx-cli-info {
  display: flex;
  align-items: center;
  gap: 12px;
}
.omx-cli-icon {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  flex-shrink: 0;
}
.omx-cli-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-cli-vendor {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}
.omx-cli-tag {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
}
.omx-cli-desc {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-media-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 18px;
}
.omx-provider-choice {
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  padding: 14px;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-provider-choice:hover {
  border-color: var(--dsw-alias-border-l2);
}
.omx-provider-choice.active {
  border-color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-3);
}
.omx-provider-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-provider-caps {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  margin-top: 6px;
  line-height: 1.4;
}
.omx-provider-form {
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.omx-form-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-collapsible-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 36px;
  padding: 0 12px;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  cursor: pointer;
}
.omx-toggle-badge {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-caps-column {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 6px;
}
.omx-caps-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}
.omx-cap-card {
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.omx-status-bar {
  margin-top: 18px;
  padding: 12px 16px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-status-bar strong {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omx-dot-separator {
  margin: 0 8px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-status-pass {
  color: var(--dsw-alias-state-success-primary);
}
.omx-cli-tools-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.omx-cli-sub {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-cli-extra {
  border-top: 1px solid var(--dsw-alias-border-l1);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omx-form-item {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-provider-form-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omnimux-modal-close-btn {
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
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  z-index: 100002;
  pointer-events: auto;
  box-shadow: 0 4px 16px var(--dsw-alias-bg-base);
  box-sizing: border-box;
  padding: 0;
}
.omnimux-modal-close-btn:hover {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
  transform: scale(1.08);
}
.omnimux-modal-close-btn:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.omnimux-modal-close-btn svg {
  pointer-events: none;
  display: block;
}
.omnimux-modal-close-btn.is-external {
  position: absolute;
  top: 0px;
  right: -50px;
}
@media (max-width: 1280px) {
  .omnimux-modal-close-btn.is-external {
    top: 14px;
    right: 14px;
    background: var(--dsw-alias-bg-layer-3);
  }
}
.omnimux-modal-close-btn.is-top-right {
  position: absolute;
  top: 16px;
  right: 16px;
}
.omnimux-modal-close-btn.is-inline {
  position: static;
  flex-shrink: 0;
}
.omnimux-login-gate-close {
  position: absolute;
  top: 18px;
  right: 18px;
  z-index: 20;
}
.omnimux-login-gate-hero {
  position: relative;
  width: 348px;
  flex: 0 0 348px;
  height: 100%;
  padding: 32px 30px 36px;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  overflow: hidden;
  user-select: none;
  background: linear-gradient(
    145deg,
    color-mix(in srgb, var(--dsw-alias-brand-primary, #4c1d95) 55%, #3b0764) 0%, /* exempt-ui03: 登录门禁背景渐变深色底 */
    var(--dsw-alias-brand-primary, #6d28d9) 45%,
    #3b0764 100% /* exempt-ui03: 登录门禁背景渐变深色底 */
  );
}
.omnimux-login-gate-hero::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 48px;
  background: linear-gradient(
    to right,
    transparent 0%,
    color-mix(in srgb, var(--dsw-alias-bg-base) 35%, transparent) 50%,
    var(--dsw-alias-bg-base) 100%
  );
  pointer-events: none;
  z-index: 6;
}
.omnimux-login-gate-hero-glow {
  position: absolute;
  top: 15%;
  left: 50%;
  width: 220px;
  height: 220px;
  transform: translateX(-50%);
  border-radius: 50%;
  background: radial-gradient(
    circle at center,
    color-mix(in srgb, var(--dsw-alias-brand-primary, #ec4899) 40%, transparent) 0%,
    color-mix(in srgb, var(--dsw-alias-brand-primary, #a855f7) 25%, transparent) 40%,
    transparent 70%
  );
  filter: blur(28px);
  pointer-events: none;
  animation: omnimux-login-gate-pulse 5s ease-in-out infinite alternate;
}
.omnimux-login-gate-hero-media {
  position: absolute;
  inset: 0;
  background-image:
    radial-gradient(circle at 50% 25%, color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 25%, transparent) 0%, color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 14%, transparent) 30%, color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 5%, transparent) 55%, transparent 75%),
    url('https://images.unsplash.com/photo-1544551763-46a013bb70d5?auto=format&fit=crop&w=800&q=80'),
    ${LOGIN_GATE_SEA_URI};
  background-size: cover;
  background-position: center 25%;
  mix-blend-mode: overlay;
  opacity: 0.92;
  transform: scale(1.04);
  animation: omnimux-login-gate-float 12s ease-in-out infinite alternate;
  pointer-events: none;
}
.omnimux-login-gate-hero-jellyfish {
  position: absolute;
  top: 15px;
  left: 50%;
  transform: translateX(-50%);
  width: 280px;
  height: 280px;
  object-fit: cover;
  object-position: center;
  background-image: ${LOGIN_GATE_JELLY_URI};
  background-repeat: no-repeat;
  background-size: cover;
  background-position: center;
  mask-image: radial-gradient(ellipse at 50% 54%, black 20%, transparent 68%);
  -webkit-mask-image: radial-gradient(ellipse at 50% 54%, black 20%, transparent 68%);
  opacity: 0.92;
  filter: drop-shadow(0 10px 24px rgba(0, 0, 0, 0.45)) contrast(1.15) brightness(1.08); /* exempt-ui03: 果冻发光投影 */
  pointer-events: none;
}
.omnimux-login-gate-hero-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--dsw-alias-bg-mask-1, #0f0823) 45%, transparent) 0%,
    color-mix(in srgb, var(--dsw-alias-bg-mask-1, #140a2d) 12%, transparent) 28%,
    transparent 45%,
    color-mix(in srgb, var(--dsw-alias-bg-mask-1, #140a2d) 45%, transparent) 70%,
    color-mix(in srgb, var(--dsw-alias-bg-mask-1, #0f0823) 88%, transparent) 100%
  );
  pointer-events: none;
  z-index: 5;
}
.omnimux-login-gate-hero-type {
  position: relative;
  z-index: 10;
  display: flex;
  flex-direction: column;
  margin-bottom: 0;
  padding-bottom: 8px;
  overflow: visible;
}
.omnimux-login-gate-hero-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 2.5px;
  text-transform: uppercase;
  color: var(--dsw-alias-label-on-color);
  margin-bottom: 6px;
  opacity: 0.9;
}
.omnimux-login-gate-hero-tag-dot {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary, #c084fc);
  box-shadow: 0 0 8px var(--dsw-alias-brand-primary, #c084fc);
}
.omnimux-login-gate-hero-brand {
  font-family: 'Plus Jakarta Sans', 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', sans-serif;
  font-size: 32px;
  font-weight: 800;
  letter-spacing: -0.8px;
  line-height: 1.05;
  color: var(--dsw-alias-label-on-color);
  text-shadow: 0 4px 18px rgba(0, 0, 0, 0.5), 0 0 20px color-mix(in srgb, var(--dsw-alias-brand-primary, #a855f7) 30%, transparent); /* exempt-ui03: 品牌大字阴影 */
}
.omnimux-login-gate-hero-title,
.omnimux-login-gate-hero-ai {
  font-family: 'Cinzel', 'Playfair Display', 'Didot', 'Songti SC', 'STSong', Georgia, serif;
  font-size: 70px; /* exempt-ui10: 登录门禁 Hero 品牌大字，非一级 Stage 页头 */
  font-weight: 800;
  line-height: 1.08;
  letter-spacing: -1.5px;
  margin-top: 2px;
  padding-bottom: 6px;
  overflow: visible;
  background: linear-gradient(180deg, var(--dsw-alias-label-on-color) 30%, color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-label-on-color)) 100%);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  color: transparent;
  text-shadow: none;
  filter: drop-shadow(0 6px 24px rgba(0, 0, 0, 0.6)); /* exempt-ui03: 标题投影 */
}
.omnimux-login-gate-content {
  position: relative;
  width: 472px;
  flex: 1 1 472px;
  height: 100%;
  padding: 42px 40px 36px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background: var(--dsw-alias-bg-base);
}
.omnimux-login-gate-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}
.omnimux-login-gate-brand-logo {
  position: relative;
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  border-radius: 8px;
  overflow: visible;
  background: #b8b7ff; /* exempt-ui03: 登录门禁香芋紫品牌底板 */
  border: 1px solid color-mix(in srgb, #7961f2 25%, transparent); /* exempt-ui03: 品牌锁扣边框 */
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35), 0 0 10px color-mix(in srgb, #7961f2 15%, transparent); /* exempt-ui03: 品牌锁扣阴影 */
}
.omnimux-login-gate-brand-logo::before {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1px dashed color-mix(in srgb, #7961f2 45%, transparent); /* exempt-ui03: 品牌虚线框 */
  border-radius: 11px;
  pointer-events: none;
}
.omnimux-login-gate-brand-logo svg {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 7px;
}
.omnimux-login-gate-brand-title {
  font-family: 'Playfair Display', 'Cinzel', 'Didot', 'Songti SC', 'STSong', Georgia, serif;
  font-size: 22px; /* exempt-ui10: 登录门禁品牌标题衬线字，非一级 Stage 页头 */
  font-weight: 700;
  letter-spacing: -0.3px;
  color: var(--dsw-alias-label-primary, #fff);
}
.omnimux-login-gate-headline {
  margin: 0 0 10px;
  font-size: 22px; /* exempt-ui10: 登录门禁营销标题，非一级 Stage 页头 */
  font-weight: 700;
  line-height: 1.35;
  letter-spacing: -0.3px;
  color: var(--dsw-alias-label-primary, #fff);
}
.omnimux-login-gate-subdeck {
  margin: 0 0 26px;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary, #a1a1aa);
}
.omnimux-login-gate-features {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omnimux-login-gate-feature {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  font-size: 14.5px; /* exempt-ui10: 登录门禁营销正文微调，非 Stage 页头 */
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary, #d4d4d8);
}
.omnimux-login-gate-bullet {
  width: 6px;
  height: 6px;
  margin-top: 7px;
  flex: 0 0 6px;
  border-radius: 1px;
  background: var(--dsw-alias-label-tertiary, #71717a);
}
.omnimux-login-gate-footer {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 12px;
  margin-top: 24px;
}
.omnimux-login-gate-cta {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  height: 40px !important;
  padding: 0 28px !important;
  font-size: 14.5px !important; /* exempt-ui10: 登录门禁营销正文微调，非 Stage 页头 */
  font-weight: 700 !important;
  border-radius: 8px !important;
  border: none !important;
  background: var(--login-gate-cta-bg, #ffffff) !important;
  color: var(--login-gate-cta-text, #09090b) !important; /* --dsw- */
  box-shadow: 0 4px 14px rgba(255, 255, 255, 0.15) !important; /* exempt-ui03: CTA发光阴影 */
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) !important;
  cursor: pointer !important;
  text-decoration: none !important;
}
.omnimux-login-gate-cta:hover:not(:disabled):not([aria-disabled="true"]) {
  background: var(--login-gate-cta-hover, #f4f4f5) !important; /* --dsw- */
  color: var(--login-gate-cta-text, #09090b) !important; /* --dsw- */
  transform: translateY(-1px) !important;
  box-shadow: 0 6px 20px rgba(255, 255, 255, 0.25) !important; /* exempt-ui03: CTA Hover阴影 */
}
.omnimux-login-gate-cta:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--login-gate-cta-active, #e4e4e7) !important; /* --dsw- */
  color: var(--login-gate-cta-text, #09090b) !important; /* --dsw- */
  transform: translateY(0) !important;
  box-shadow: 0 2px 8px rgba(255, 255, 255, 0.15) !important; /* exempt-ui03: CTA Active阴影 */
}
.omnimux-login-gate-waiting {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, rgba(255, 255, 255, 0.04));
  border: 1px solid var(--dsw-alias-border-l1, rgba(255, 255, 255, 0.08));
}
.omnimux-login-gate-reopen {
  flex: 0 0 auto;
  height: 32px !important;
  padding: 0 10px !important;
  font-size: 12px !important;
  font-weight: 600 !important;
  color: var(--dsw-alias-label-secondary, #d4d4d8) !important;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.omnimux-login-gate-reopen:hover {
  color: var(--dsw-alias-label-primary, #ffffff) !important;
}
.omnimux-login-gate-waiting-info {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, #d4d4d8);
}
.omnimux-login-gate-spinner {
  width: 16px;
  height: 16px;
  flex: 0 0 16px;
  border: 2px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.2));
  border-top-color: var(--dsw-alias-brand-primary, #a855f7);
  border-radius: 50%;
  animation: omnimux-login-gate-spin 0.8s linear infinite;
}
.omnimux-login-gate-code {
  font-family: var(--dsw-font-markdown-code-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.4px;
  padding: 2px 8px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #9333ea) 25%, transparent);
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #9333ea) 40%, transparent);
  color: color-mix(in srgb, var(--dsw-alias-label-primary, #d8b4fe) 80%, var(--dsw-alias-brand-primary, #d8b4fe));
}
.omnimux-login-gate-hint {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, inherit);
  line-height: 1.5;
}
.omnimux-login-gate-error {
  margin: 0;
  width: 100%;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary, inherit);
  line-height: 1.5;
}
.omnimux-login-gate-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
@keyframes omnimux-login-gate-float {
  0% { transform: scale(1.02) translateY(0); }
  100% { transform: scale(1.06) translateY(-6px); }
}
@keyframes omnimux-login-gate-pulse {
  0% { opacity: 0.5; transform: translateX(-50%) scale(0.92); }
  100% { opacity: 0.95; transform: translateX(-50%) scale(1.12); }
}
@keyframes omnimux-login-gate-spin {
  to { transform: rotate(360deg); }
}
@keyframes omnimux-backdrop-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes omnimux-dialog-in {
  from { opacity: 0; transform: scale(0.97); }
  to { opacity: 1; transform: scale(1); }
}
@keyframes omnimux-popover-in {
  from { opacity: 0; transform: translateY(-4px) scale(0.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@keyframes omnimux-opacity-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.42; }
}
@media (max-width: 860px) {
  .omnimux-login-gate-dialog {
    width: 92vw;
    height: auto;
    max-height: calc(100vh - 24px);
    flex-direction: column;
  }
  .omnimux-login-gate-hero,
  .omnimux-login-gate-content {
    width: 100%;
    flex: none;
  }
  .omnimux-login-gate-hero {
    height: 220px;
    padding: 24px;
  }
  .omnimux-login-gate-hero-title,
  .omnimux-login-gate-hero-ai { font-size: 52px; /* exempt-ui10: Hero 品牌大字 */ line-height: 1.08; padding-bottom: 4px; }
  .omnimux-login-gate-hero-brand { font-size: 24px; }
  .omnimux-login-gate-content { padding: 28px 24px; }
}

.omnimux-profile {
  padding: 20px;
  color: var(--dsw-alias-label-primary, inherit);
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 520px;
}
.omnimux-profile-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}
.omnimux-profile-card {
  background: var(--dsw-alias-bg-base, rgba(127,127,127,.08));
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35));
  border-radius: 10px;
  padding: 14px 16px;
}
.omnimux-profile-card--identity,
.omnimux-profile-card--quota {
  display: flex;
  align-items: center;
}
.omnimux-profile-card--identity { gap: 12px; }
.omnimux-profile-card--quota { gap: 16px; }
.omnimux-profile-card--details { padding: 4px 16px; }
.omnimux-profile-card--signed-out {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: flex-start;
}
.omnimux-profile-identity {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omnimux-profile-name {
  font-size: 15px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omnimux-profile-username {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, rgba(127,127,127,.9));
}
.omnimux-profile-error {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
  line-height: 1.5;
}
.omnimux-profile-quota {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-profile-label {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, rgba(127,127,127,.9));
}
.omnimux-profile-value {
  font-size: 13px;
  color: var(--dsw-alias-label-primary, inherit);
  word-break: break-all;
  text-align: right;
}
.omnimux-profile-quota-amount {
  font-size: 22px; /* exempt-ui10: 配额数字强调，非标题 */
  font-weight: 600;
  line-height: 1.2;
}
.omnimux-profile-quota-used {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, rgba(127,127,127,.9));
}
.omnimux-profile-quota-track {
  height: 4px;
  border-radius: 2px;
  background: var(--dsw-alias-border-l2, rgba(127,127,127,.35));
  overflow: hidden;
  margin-top: 2px;
}
.omnimux-profile-quota-fill {
  width: var(--quota-used);
  height: 100%;
  border-radius: 2px;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
}
.omnimux-profile-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 16px;
  padding: 9px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35));
}
.omnimux-profile-row[data-last="true"] { border-bottom: none; }
.omnimux-profile-message {
  margin: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, rgba(127,127,127,.9));
  line-height: 1.5;
}
.omnimux-profile-logout { align-self: flex-start; }
.omnimux-avatar {
  position: relative;
  cursor: pointer;
  flex: 0 0 auto;
}
.omnimux-avatar-edit {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--dsw-alias-bg-mask-1);
  color: var(--dsw-alias-label-primary-inverted);
  font-size: 12px;
  opacity: 0;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  pointer-events: none;
}
.omnimux-avatar:hover .omnimux-avatar-edit { opacity: 1; }
.omnimux-profile-avatar-face,
.omnimux-profile-avatar-img {
  width: var(--avatar-size, 44px);
  height: var(--avatar-size, 44px);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  font-weight: 600;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
  color: var(--dsw-alias-label-primary-inverted);
}
.omnimux-profile-avatar-img {
  display: block;
  object-fit: cover;
  background: none;
}
.omnimux-profile-avatar-face[data-large="true"] { font-size: 28px; }
.omnimux-profile-avatar-preview { display: flex; justify-content: center; }
.omnimux-profile-hues {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.omnimux-profile-hues-label {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, rgba(127,127,127,.9));
}
.omnimux-profile-hue-swatch {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: hsl(var(--hue) 70% 55%);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2, rgba(127,127,127,.35));
}
.omnimux-profile-hue[data-active="true"] .omnimux-profile-hue-swatch {
  box-shadow: inset 0 0 0 2px var(--dsw-alias-label-primary, inherit);
}
.omnimux-profile-avatar-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.omnimux-profile-hint {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.omnimux-plugins {
  padding: 0 20px 24px;
  color: var(--dsw-alias-label-primary, inherit);
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.omnimux-plugins-toolbar {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 10px;
}
.omnimux-plugins-search { flex: 0 1 280px; max-width: 280px; }
.omnimux-plugins-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  align-items: stretch;
  gap: 12px;
}
.omnimux-plugins-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 176px;
  border-radius: 12px;
  padding: 16px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.08));
}
.omnimux-plugins-card-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  cursor: pointer;
  outline: none;
}
.omnimux-plugins-title-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}
.omnimux-plugins-icon {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: grid;
  place-items: center;
  background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.10));
  color: var(--dsw-alias-label-primary, inherit);
  flex: 0 0 auto;
}
.omnimux-plugins-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
  padding-right: 36px;
}
.omnimux-plugins-title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
}
.omnimux-plugins-badge {
  font-size: 12px;
  line-height: 16px;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
}
.omnimux-plugins-badge[data-state="installed"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
.omnimux-plugins-badge[data-state="update"] {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 14%, transparent);
  color: var(--dsw-alias-label-primary);
}
.omnimux-plugins-badge[data-state="available"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
.omnimux-plugins-summary {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  opacity: 0.72;
}
.omnimux-plugins-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omnimux-plugins-tag {
  font-size: 12px;
  line-height: 16px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-interactive-bg-hover);
  white-space: nowrap;
}
.omnimux-plugins-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  margin-top: auto;
}
.omnimux-plugins-more {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 1;
}
.omnimux-plugins-popover {
  position: absolute;
  top: 40px;
  right: 8px;
  z-index: 5;
  min-width: 200px;
  max-width: 260px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 8px 24px var(--dsw-alias-bg-mask-1);
  animation: omnimux-popover-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-plugins-menu-item {
  width: 100%;
  justify-content: flex-start;
}
.omnimux-plugins-menu-item-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
}
.omnimux-plugins-menu-hint {
  font-size: 12px;
  line-height: 16px;
  opacity: 0.72;
}
.omnimux-plugins-muted { opacity: 0.7; font-size: 13px; margin: 0; }
.omnimux-plugins-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  margin: 0;
}
.omnimux-plugins-restart { align-self: flex-start; }
.omnimux-plugins-gate {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 16px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04));
  border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.08));
}
.omnimux-plugins-gate-code {
  margin: 0;
  font-size: 14px;
  letter-spacing: 2px;
  font-family: var(--dsw-font-markdown-code-font-family, monospace);
}
.omnimux-plugins-gate-waiting {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.omnimux-update-action {
  flex: none;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  align-self: center;
  padding-right: 2px;
}
.omnimux-update-action-btn {
  border-radius: 999px;
  height: 28px;
}
.omnimux-update-action-btn[data-status="readyToRestart"] {
  box-shadow: 0 0 10px color-mix(in srgb, var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary, #fff)) 70%, transparent);
}
.omnimux-update-action-icon {
  display: inline-flex;
  align-items: center;
}

.omnimux-models-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0;
}
.omnimux-models-card + .omnimux-models-card {
  border-top: 0;
  padding-top: 4px;
}
.omnimux-models-card__head {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-inline: 2px;
}
.omnimux-models-card__title {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
  text-wrap: balance;
}
.omnimux-models-card__desc {
  margin: 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}
.omnimux-models-card__body {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
/* 分组：标题 + Inset Grouped 卡片（对齐 macOS GroupedFormStyle 与 DESIGN.md v3.0） */
.omnimux-models-card__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.omnimux-models-card__group-title {
  margin: 0;
  padding-inline: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
}
.omnimux-models-card__group-card {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
  overflow: hidden;
}
.omnimux-models-card__group-foot {
  margin: 2px 0 0;
  padding-inline: 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  text-wrap: pretty;
}
.omnimux-models-card__group-error {
  padding-inline: 4px;
}
.omnimux-models-card__group-card [aria-haspopup="listbox"] {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l2);
}
:where(body[data-ds-dark-theme], [data-theme="dark"]) .omnimux-models-card__group-card [aria-haspopup="listbox"] {
  background: var(--dsw-alias-bg-layer-2);
}
.omnimux-models-card__row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  min-height: 48px;
  box-sizing: border-box;
}
.omnimux-models-card__row + .omnimux-models-card__row::before {
  content: '';
  position: absolute;
  top: 0;
  inset-inline: 16px;
  height: 1px;
  background: var(--dsw-alias-border-l1);
  pointer-events: none;
}
.omnimux-models-card__row--with-note {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding-block: 10px;
}
.omnimux-models-card__row-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  width: 100%;
  min-width: 0;
}
.omnimux-models-card__row-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}
.omnimux-models-card__row-note {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-warn-label);
}
.omnimux-models-card__row-label {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
}
.omnimux-models-card__row-body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
}
.omnimux-models-card__row-body > :not(.omnimux-models-card__reset):not(.omnimux-models-card__action) {
  flex: 0 1 240px;
  width: min(240px, 100%);
  min-width: 0;
  max-width: 100%;
}
.omnimux-models-card__row-body > .omnimux-models-card__reset,
.omnimux-models-card__action {
  width: auto;
  min-width: 0;
  flex: 0 0 auto;
  white-space: nowrap;
}
.omnimux-models-card__reset {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
}
.omnimux-models-card__reset:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}
.omnimux-models-card__sync-row {
  gap: 16px;
}
.omnimux-models-card__status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}
.omnimux-models-card__toggle-row {
  min-height: 44px;
  padding: 0 16px;
  gap: 16px;
  transition: background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
@media (hover: hover) {
  .omnimux-models-card__toggle-row:hover:not(.omnimux-models-card__toggle-row--disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.omnimux-models-card__toggle-label {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  min-height: 44px;
  padding-block: 10px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 400;
  line-height: 20px;
  cursor: pointer;
  user-select: none;
  overflow-wrap: anywhere;
}
.omnimux-models-card__toggle-row--disabled .omnimux-models-card__toggle-label {
  opacity: 0.48;
  cursor: not-allowed;
}
@media (max-width: 560px) {
  .omnimux-models-card__row-main {
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }
  .omnimux-models-card__row-body {
    flex-wrap: wrap;
    justify-content: flex-start;
    width: 100%;
  }
  .omnimux-models-card__row-body > :not(.omnimux-models-card__reset):not(.omnimux-models-card__action) {
    flex: 1 1 100%;
    width: 100%;
  }
  .omnimux-models-card__row-body > .omnimux-models-card__reset {
    width: auto;
  }
}
.omnimux-models-card__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.omnimux-models-card__field-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omnimux-models-card__label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.omnimux-models-card__hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}
.omnimux-models-card__error {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}
.omnimux-chat-toggle-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, inherit);
  cursor: pointer;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-chat-toggle-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.08));
  color: var(--dsw-alias-label-primary, inherit);
}
.omnimux-chat-toggle-btn[data-active="true"] {
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-interactive-bg-active, rgba(255, 255, 255, 0.12));
}

.omnimux-quota-gate-backdrop,
.omnimux-quota-gate-backdrop *,
.omnimux-quota-gate-dialog,
.omnimux-quota-gate-dialog * {
  box-sizing: border-box;
}
.omnimux-quota-gate-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.75));
  animation: omnimux-backdrop-fade-in var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-quota-gate-dialog {
  position: relative;
  width: min(420px, calc(100vw - 32px));
  padding: 24px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.1));
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 16px 48px var(--dsw-alias-bg-mask-1);
  animation: omnimux-dialog-in var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)) forwards;
}
.omnimux-quota-gate-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.omnimux-quota-gate-dialog h2 { margin: 0; font-size: 18px; }
.omnimux-quota-gate-dialog p { margin: 0 0 16px; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.omnimux-quota-gate-close { position: absolute; top: 12px; right: 12px; width: 32px; height: 32px; }
.omnimux-quota-gate-icon { display: inline-flex; align-items: center; color: var(--dsw-alias-state-warn-primary); flex: none; }
.omnimux-quota-gate-actions { display: flex; gap: 8px; justify-content: flex-end; }

/* ── Defensive hiding of official StatsLine in composer dock ──
   StatsLine 占位恒在 slot conversation.composer.dock 内，其可见根元素类名后缀为 _anchor；
   不同宿主构建的哈希前缀会变（如 K-8v-a_anchor），故按 slot + 结构匹配，不依赖前缀。
   保留旧哈希选择器作兼容。 */
[class*="StatsLine_root"],
.FJxK0a_root,
[data-slot="conversation.composer.dock"] > [class*="_root"],
[data-slot="conversation.composer.dock"] [class*="_anchor"] {
  display: none !important;
}

/* ── Defensive hiding of official ContextMeter (token usage progress ring) in composer ──
   注意：整条规则的任何一个选择器非法都会让浏览器丢弃整条规则。原规则里把 :has 嵌套进
   另一个 :has（非法写法），导致整条 ContextMeter 隐藏规则被丢弃、上下文环一直显示。
   这里把「基础类名/属性」与「卡片内 :has 兜底」拆成两条独立规则，且不再嵌套 :has。 */
html body [class*="JdJrwG_root"],
html body [class*="ContextMeter_root"],
.JdJrwG_root,
[class*="ContextMeter_root"] {
  display: none !important;
}
[data-composer-card] [class*="trailing"] [data-context-meter],
[data-composer-card] [class*="trailing"] > [class*="_root"]:has(svg circle),
[data-composer-card] [class*="trailing"] > span:has(button[aria-label*="上下文已用"]),
[data-composer-card] [class*="trailing"] > span:has(button[aria-label*="context used"]),
[data-composer-card] [class*="trailing"] > span:has(svg circle[class*="fill"]),
[data-composer-card] [class*="trailing"] button[aria-label*="上下文已用"],
[data-composer-card] [class*="trailing"] button[aria-label*="context used"],
[class*="trailing"] > span:has(button[aria-haspopup="dialog"]),
button[aria-label*="上下文已用"],
button[aria-label*="context used"] {
  display: none !important;
}

/* ── 官方「更多」菜单：Alpha 内测标识（Issue #3823） ──
   行内容由 MenuItemButton 的 children 渲染进 .itemLabel（单行省略）。
   Alpha 行用一个撑满的 inline-flex 包裹：文案可省略、标识 flex:none 不被吞掉。 */
.omnimux-explore-more-label {
  display: inline-flex;
  align-items: center;
  width: 100%;
  min-width: 0;
}

.omnimux-explore-more-label-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.omnimux-explore-more-alpha {
  flex: none;
  margin-inline-start: 6px;
  padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  white-space: nowrap;
}

${EXPLORE_MORE_PIN_CSS}

/* First-run "use your own key" panel: text conversation model only */
.omx-key-panel {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.omx-key-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px 22px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.14)); /* exempt-ui03: 面板描边回退 */
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1, rgba(255, 255, 255, 0.04)); /* exempt-ui03: 面板底色回退 */
}
.omx-key-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.omx-key-card-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-key-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.omx-key-chip {
  height: 32px;
  padding: 0 16px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.16)); /* exempt-ui03: chip 描边回退 */
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.05)); /* exempt-ui03: chip 底色回退 */
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
.omx-key-chip[aria-pressed='true'] {
  border-color: var(--dsw-alias-label-primary, #ffffff); /* exempt-ui03: 选中 chip 描边回退 */
  background: var(--dsw-alias-label-primary, #ffffff); /* exempt-ui03: 选中 chip 底色回退 */
  color: var(--dsw-alias-bg-base, #0b0b0d); /* exempt-ui03: 选中 chip 文字回退 */
}
.omx-key-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omx-key-label {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.omx-key-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omx-key-input-row > *:first-child {
  flex: 1 1 auto;
  min-width: 0;
}
.omx-key-reveal {
  flex: none;
  height: 28px;
  padding: 0 8px;
  color: var(--dsw-alias-label-secondary);
}
.omx-key-actions {
  display: flex;
  justify-content: flex-end;
}
.omx-key-actions button {
  height: 32px;
  padding: 0 20px;
  border-radius: 10px;
  background: var(--dsw-alias-label-primary, #ffffff); /* exempt-ui03: 继续按钮底色回退 */
  color: var(--dsw-alias-bg-base, #0b0b0d); /* exempt-ui03: 继续按钮文字回退 */
  font-size: 14px;
  font-weight: 600;
}
.omx-key-panel [class*="InputField-control"] {
  box-sizing: border-box;
  height: 40px;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.16)); /* exempt-ui03: 输入框描边回退 */
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.05)); /* exempt-ui03: 输入框底色回退 */
}
.omx-key-panel input {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
#omnimux-key-model {
  box-sizing: border-box;
  width: 100%;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.16)); /* exempt-ui03: 下拉框描边回退 */
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.05)); /* exempt-ui03: 下拉框底色回退 */
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
@media (max-width: 720px) {
  .omx-key-card { padding: 16px; }
  .omx-key-chip { height: 32px; padding: 0 12px; }
}

${AGENT_PRESET_AVATAR_CSS}

.omx-agent-shell {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 16px;
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-2));
}
.omx-agent-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.omx-agent-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-agent-subtitle {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.omx-agent-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.omx-agent-status {
  min-width: 120px;
  padding: 8px 14px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, rgba(255, 255, 255, 0.06));
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  text-align: center;
}
.omx-agent-status.busy {
  opacity: 0.7;
}
.omx-agent-grid-wrap {
  container-type: inline-size;
}
.omx-agent-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
@container (max-width: 480px) {
  .omx-agent-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.omx-agent-card {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 14px;
  width: 100%;
  height: auto;
  min-height: 78px;
  padding: 14px 16px;
  white-space: normal;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
body[data-ds-dark-theme] .omx-agent-card,
[data-theme="dark"] .omx-agent-card {
  background: var(--dsw-alias-bg-layer-2);
}
.omx-agent-card > span {
  display: contents;
}
.omx-agent-card:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}
.omx-agent-card.selected,
.omx-agent-card.selected:hover:not(:disabled):not([aria-disabled="true"]),
.omx-agent-card.selected:active:not(:disabled):not([aria-disabled="true"]) {
  background: var(--omnimux-accent-container, var(--dsw-alias-bg-layer-3));
  border-color: var(--omnimux-accent-ring, var(--dsw-alias-border-l3));
  box-shadow: none;
}
.omx-agent-card.disabled {
  opacity: 0.5;
  cursor: default;
}
.omx-agent-icon[data-agent-icon="claude"] { color: #d97757; /* exempt-ui03: Claude 品牌色 */ }
.omx-agent-icon[data-agent-icon="codex"] { color: var(--dsw-alias-label-primary); }
.omx-agent-icon[data-agent-icon="kimi"] { color: #4c8dff; /* exempt-ui03: Kimi 品牌色 */ }
.omx-agent-icon[data-agent-icon="qwen"] { color: #615ced; /* exempt-ui03: Qwen 品牌色 */ }
.omx-agent-brand-image { object-fit: contain; }
body:not([data-ds-dark-theme]) .omx-agent-brand-image.is-dark,
body[data-ds-dark-theme] .omx-agent-brand-image.is-light { display: none; }
.omx-agent-icon-letter {
  font-size: 16px;
  font-weight: 700;
}
.omx-agent-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-3, rgba(255, 255, 255, 0.08));
  font-size: 16px;
  font-weight: 700;
}
.omx-agent-card-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 auto;
}
.omx-agent-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.omx-agent-badge {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
}
.omx-agent-badge[data-kind="connected"] {
  color: var(--dsw-alias-state-success-primary);
}
.omx-agent-badge[data-kind="cli-ready"] {
  color: var(--dsw-alias-label-primary);
}
.omx-agent-name {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
}
.omx-agent-version {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  line-height: 1.3;
}
.omx-agent-model-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omx-agent-model-label {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-agent-model-target {
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omx-agent-warn {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-state-warn-secondary);
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  font-size: 12px;
  line-height: 1.5;
}
.omx-oauth-box {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
}
.omx-oauth-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.omx-oauth-status {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-device-code-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.omx-device-code {
  padding: 6px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-markdown-code-font-family);
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 0.08em;
  user-select: all;
}
.omx-oauth-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omx-oauth-manual-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.omx-oauth-manual-row > *:first-child {
  flex: 1 1 auto;
  min-width: 0;
}
@media (max-width: 720px) {
  .omx-agent-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .omx-agent-head {
    flex-direction: column;
    align-items: stretch;
  }
  .omx-oauth-manual-row {
    flex-direction: column;
    align-items: stretch;
  }
}
.omx-agent-source {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}
.omx-agent-source[data-source="live"] {
  color: var(--dsw-alias-brand-primary);
}
.omx-agent-source-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}
.omx-agent-selected-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omx-agent-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px 12px;
  padding-top: 4px;
}
.omx-agent-footer[data-has-selection="true"] {
  padding-top: 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omx-agent-footer-secondary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-right: auto;
  min-width: 0;
  max-width: 100%;
}
.omx-agent-footer-primary {
  margin-left: auto;
  max-width: 100%;
}
/* OmniMux onboarding */
.omnimux-onboarding-login-status {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
}
.omnimux-onboarding-login-dialog .omx-device-code-row {
  margin-top: 12px;
}
.omnimux-onboarding-login-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}
.omnimux-onboarding-login-actions button {
  min-height: 36px;
  border-radius: 12px;
}
.omnimux-native-runtime-surface {
  min-height: 100%;
  display: flex;
  background: var(--dsw-alias-bg-base);
}
.omnimux-native-runtime-page {
  width: min(640px, calc(100% - 48px));
  margin: auto;
  padding: 56px 0;
  color: var(--dsw-alias-label-primary);
}
.omnimux-native-runtime-header {
  margin-bottom: 24px;
}
.omnimux-native-runtime-header h1 {
  margin: 0;
  font-size: clamp(27px, 4vw, 36px);
  font-weight: 550;
  line-height: 1.2;
}
.omnimux-native-runtime-header p {
  margin: 12px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 15px;
  line-height: 24px;
}
.omnimux-native-runtime-page .omnimux-native-runtime-signin {
  min-height: 44px;
  padding-inline: 22px;
}
.omnimux-native-runtime-alternatives {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 24px;
}
.omnimux-native-runtime-alternatives button {
  min-height: 40px;
}
.omnimux-native-runtime-error {
  margin: 16px 0 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 14px;
  line-height: 22px;
}
.omnimux-native-runtime-page > footer {
  margin-top: 28px;
}
.omnimux-native-runtime-footer {
  display: flex;
  justify-content: space-between;
}
.omnimux-native-runtime-skip {
  margin-inline-start: auto;
}
.omx-agent-empty {
  margin: 8px 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 14px;
  line-height: 22px;
}
.omx-agent-grid.is-loaded {
  animation: omx-agent-grid-enter 180ms var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-agent-grid.is-scanning {
  opacity: 0.62;
  transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-agent-skeleton-card {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-height: 78px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: transparent;
  box-sizing: border-box;
}
.omx-agent-skeleton-icon,
.omx-agent-skeleton-bar {
  position: relative;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
}
.omx-agent-skeleton-icon {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  flex: none;
}
.omx-agent-skeleton-copy {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}
.omx-agent-skeleton-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omx-agent-skeleton-bar {
  display: block;
  border-radius: 6px;
}
.omx-agent-skeleton-bar.is-title {
  width: 46%;
  height: 15px;
}
.omx-agent-skeleton-bar.is-badge {
  width: 56px;
  height: 20px;
  border-radius: 999px;
  flex: none;
}
.omx-agent-skeleton-bar.is-sub {
  width: 72%;
  height: 13px;
}
.omx-agent-skeleton-icon::after,
.omx-agent-skeleton-bar::after {
  content: "";
  position: absolute;
  inset: 0;
  transform: translateX(-100%);
  background: linear-gradient(90deg, transparent 0%, var(--dsw-alias-bg-layer-3) 50%, transparent 100%);
  animation: omx-agent-shimmer 1.35s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}
.omx-agent-skeleton-card:nth-child(2) .omx-agent-skeleton-icon::after,
.omx-agent-skeleton-card:nth-child(2) .omx-agent-skeleton-bar::after {
  animation-delay: 90ms;
}
.omx-agent-skeleton-card:nth-child(3) .omx-agent-skeleton-icon::after,
.omx-agent-skeleton-card:nth-child(3) .omx-agent-skeleton-bar::after {
  animation-delay: 180ms;
}
.omx-agent-skeleton-card:nth-child(4) .omx-agent-skeleton-icon::after,
.omx-agent-skeleton-card:nth-child(4) .omx-agent-skeleton-bar::after {
  animation-delay: 270ms;
}
.omx-agent-scan-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 10px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 1.5;
}
.omx-agent-scan-error-text {
  min-width: 0;
  flex: 1 1 auto;
}
@keyframes omx-agent-shimmer {
  100% { transform: translateX(100%); }
}
@keyframes omx-agent-grid-enter {
  from { transform: translateY(4px); }
  to { transform: translateY(0); }
}

@media (prefers-reduced-motion: reduce) {
  .omx-agent-skeleton-icon::after,
  .omx-agent-skeleton-bar::after {
    display: none;
    animation: none;
  }
  .omx-agent-skeleton-icon,
  .omx-agent-skeleton-bar {
    animation: omnimux-opacity-pulse 1.8s ease-in-out infinite;
  }
  .omx-agent-grid.is-loaded {
    animation: none;
  }
  .omx-agent-grid.is-scanning {
    transition: none;
  }
  .omnimux-login-gate-backdrop,
  .omnimux-login-gate-dialog,
  .omnimux-quota-gate-backdrop,
  .omnimux-quota-gate-dialog,
  .omnimux-plugins-popover,
  .omnimux-login-gate-hero-glow,
  .omnimux-login-gate-hero-media {
    animation: none;
  }
  .omnimux-login-gate-spinner {
    border-color: var(--dsw-alias-brand-primary, #a855f7);
    animation: omnimux-opacity-pulse 1.6s ease-in-out infinite;
  }
  .omnimux-login-gate-cta,
  .omnimux-modal-close-btn,
  .omx-cli-card,
  .omx-provider-choice,
  .omnimux-avatar-edit,
  .omnimux-chat-toggle-btn,
  .omnimux-models-card__toggle-row,
  .omx-agent-card,
  [class*="InputBar"] [class*="trailing"] button[class*="primary"],
  [data-composer-card] [class*="trailing"] button[class*="primary"] {
    transition: none !important;
  }
  .omnimux-login-gate-cta:hover:not(:disabled):not([aria-disabled="true"]),
  .omnimux-login-gate-cta:active:not(:disabled):not([aria-disabled="true"]),
  .omnimux-modal-close-btn:hover,
  .omnimux-modal-close-btn:active {
    transform: none !important;
  }
}

/* ── In-place failure recovery (TurnFailureRecoveryCard & FailedSendRecoveryBar) ── */
.omx-fr-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
.omx-fr-dot--error { background: var(--dsw-alias-state-error-primary); }
.omx-fr-dot--warn { background: var(--dsw-alias-state-warn-label); }
.omx-fr-dot--success { background: var(--dsw-alias-state-success-primary); }

.omx-fr-hist {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-card-fill);
  overflow: hidden;
  margin: 6px 0;
}
.omx-fr-hist-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 6px 12px;
  font-size: 12px;
}
.omx-fr-hist-text {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-fr-hist-detail {
  padding: 8px 12px 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}

.omx-fr-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  margin: 8px 0;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, transparent);
  background: var(--dsw-alias-card-fill);
  color: var(--dsw-alias-label-primary);
}
.omx-fr-card[data-tone="warn"] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent);
}
.omx-fr-card[data-tone="working"] {
  border-color: var(--dsw-alias-border-l2);
}

.omx-fr-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.omx-fr-head-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}
.omx-fr-head-main .omx-fr-dot {
  margin-top: 7px;
}
.omx-fr-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.omx-fr-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.omx-fr-desc {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary);
}
.omx-fr-error {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
}
.omx-fr-cooldown {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary);
}
.omx-fr-cooldown-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
}
.omx-fr-cooldown-text {
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-state-warn-label);
}
.omx-fr-cooldown-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
  overflow: hidden;
}
.omx-fr-cooldown-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-state-warn-label);
  transition: width 250ms linear;
}
.omx-fr-quota-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.omx-fr-link-btn {
  flex-shrink: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  padding: 3px 8px;
  border-radius: 6px;
  white-space: nowrap;
  transition: background var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out), color var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out);
}
.omx-fr-link-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-fr-link-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color);
  outline-offset: 2px;
}

.omx-fr-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.omx-fr-alt-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}
.omx-fr-alt-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
}
.omx-fr-alt-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omx-fr-alt-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 5px 11px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out), border-color var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out);
}
.omx-fr-alt-chip:hover {
  background: var(--dsw-alias-card-fill-hover);
  border-color: var(--dsw-alias-border-l3);
}
.omx-fr-alt-channel {
  font-size: 11px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}
.omx-fr-alt-more {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  padding: 5px 11px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out), color var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out), border-color var(--omnimux-motion-dur-fast) var(--omnimux-motion-ease-out);
}
.omx-fr-alt-more:hover,
.omx-fr-alt-more[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}
.omx-fr-alt-chip:focus-visible,
.omx-fr-alt-more:focus-visible,
.omx-fr-send-bar-btn:focus-visible,
.omx-fr-popover-item:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color);
  outline-offset: 2px;
}

.omx-fr-byok-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.omx-fr-byok-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omx-fr-byok-meta code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
}
.omx-fr-byok-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.omx-fr-byok-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omx-fr-byok-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}
.omx-fr-byok-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}
.omx-fr-byok-input::placeholder {
  font-family: inherit;
  color: var(--dsw-alias-label-tertiary);
}
.omx-fr-byok-error {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}
.omx-fr-byok-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.omx-fr-diag {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
}
.omx-fr-diag-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
}
.omx-fr-diag-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omx-fr-diag-k {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-fr-diag-v {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-fr-diag-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}

.omx-fr-working-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.omx-fr-working-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.omx-fr-spinner {
  width: 15px;
  height: 15px;
  border-radius: 999px;
  border: 2px solid var(--dsw-alias-border-l2);
  border-top-color: var(--dsw-alias-label-primary);
  animation: omx-fr-spin 0.75s linear infinite;
  flex-shrink: 0;
}
@keyframes omx-fr-spin { to { transform: rotate(360deg); } }

.omx-fr-send-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 9px 12px;
  margin-bottom: 8px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, transparent);
  background: var(--dsw-alias-interactive-bg-hover-danger);
  font-size: 13px;
}
.omx-fr-send-bar[data-tone="warn"] {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent);
  background: var(--dsw-alias-state-warn-tertiary);
}
.omx-fr-send-bar-msg {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 200px;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 18px;
}
.omx-fr-send-bar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.omx-fr-send-bar-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.omx-fr-send-bar-btn:hover:not(:disabled) {
  background: var(--dsw-alias-card-fill-hover);
}
.omx-fr-send-bar-btn:disabled {
  cursor: not-allowed;
  opacity: 0.48;
}
.omx-fr-send-bar-btn--primary {
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  border-color: transparent;
}
.omx-fr-send-bar-btn--primary:hover:not(:disabled) {
  opacity: 0.9;
}

.omx-fr-popover-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9998;
  background: transparent;
}
.omx-fr-popover {
  position: fixed;
  z-index: 9999;
  width: min(320px, calc(100vw - 24px));
  max-height: min(460px, calc(100vh - 24px));
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-elevation-panel);
  overflow: hidden;
}
.omx-fr-popover-search-wrap {
  padding: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omx-fr-popover-search {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  outline: none;
}
.omx-fr-popover-search:focus {
  border-color: var(--dsw-alias-border-l3);
}
.omx-fr-popover-search::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.omx-fr-popover-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px 6px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omx-fr-popover-group-title {
  padding: 2px 8px 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary);
}
.omx-fr-popover-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 7px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.omx-fr-popover-item:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-fr-popover-item:disabled {
  cursor: not-allowed;
  opacity: 0.56;
}
.omx-fr-popover-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-fr-popover-item-error {
  font-size: 11px;
  color: var(--dsw-alias-state-error-primary);
  flex-shrink: 0;
}
.omx-fr-popover-empty {
  padding: 18px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

@media (max-width: 640px) {
  .omx-fr-card { padding: 12px; gap: 10px; }
  .omx-fr-head { flex-direction: column; gap: 4px; }
  .omx-fr-head > .omx-fr-link-btn { padding-left: 0; margin-left: 17px; }
  .omx-fr-diag-grid { grid-template-columns: 1fr; }
  .omx-fr-alt-chip,
  .omx-fr-alt-more { flex: 1 1 calc(50% - 4px); justify-content: center; }
  .omx-fr-send-bar { flex-direction: column; align-items: stretch; gap: 8px; }
  .omx-fr-send-bar-msg { flex: 0 0 auto; }
  .omx-fr-send-bar-actions { justify-content: flex-end; }
  .omx-fr-byok-input-wrap { flex-wrap: wrap; }
  .omx-fr-byok-input { width: 100%; }
}

@media (prefers-reduced-motion: reduce) {
  .omx-fr-spinner { animation: none; }
}


/* Interactive cost/risk confirmation card */
.omx-approval-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-card-fill, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.omx-approval-card[data-omnimux-composer-card="approval"] {
  box-sizing: border-box;
  width: 100%;
  max-width: min(var(--dsh-composer-card-max-width, 760px), 100%);
  min-width: 0;
  margin: 0 auto 8px;
  max-height: min(72dvh, calc(100dvh - 136px));
  overflow-y: auto;
  overscroll-behavior: contain;
}
.omx-approval-card--danger {
  border-color: var(--dsw-alias-state-error-primary);
}
.omx-approval-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-approval-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}
.omx-approval-sub {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary);
}
.omx-approval-specs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
}
.omx-approval-spec {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.omx-approval-spec-k {
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-approval-spec-v {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-approval-spec-v.is-warn {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.omx-approval-spec-v.is-danger {
  color: var(--dsw-alias-state-error-primary);
}
.omx-approval-note {
  padding: 8px 12px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 18px;
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.omx-approval-note.is-danger {
  border-color: var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-interactive-bg-hover-danger, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-state-error-primary);
}
.omx-approval-remember {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.omx-approval-remember input {
  width: 16px;
  height: 16px;
  accent-color: var(--dsw-alias-label-primary);
}
.omx-approval-reject {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base));
}
.omx-approval-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 64px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.omx-approval-error {
  margin: 0;
  font-size: 12px;
  color: var(--dsw-alias-state-error-primary);
}
.omx-approval-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
@media (max-width: 640px) {
  .omx-approval-card[data-omnimux-composer-card="approval"] {
    padding: 12px;
    gap: 10px;
  }
  .omx-approval-specs {
    grid-template-columns: 1fr;
  }
}

/* ── P0-3 Creative Brief Composer & Offscreen Needs-You Island ── */
.omx-cq-card {
  box-sizing: border-box;
  width: 100%;
  max-width: min(var(--dsh-composer-card-max-width, 760px), 100%);
  min-width: 0;
  margin: 0 auto 8px;
  max-height: min(72dvh, calc(100dvh - 136px));
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 8px 24px var(--dsw-alias-bg-mask-1);
}
.omx-cq-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  padding: 2px;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
}
.omx-cq-head {
  flex: none;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.omx-cq-head-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.omx-cq-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-cq-subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.omx-cq-mode-pill {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.omx-cq-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  min-width: 0;
}
.omx-cq-grid.has-preview {
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
}
.omx-cq-option {
  box-sizing: border-box;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  outline: none;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-cq-option:hover {
  border-color: var(--dsw-alias-border-l2);
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cq-option:focus-visible {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary);
}
.omx-cq-option.is-selected {
  border-color: var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-bg-layer-3);
}
.omx-cq-thumb {
  position: relative;
  width: 100%;
  min-width: 0;
  aspect-ratio: 16 / 10;
  border-radius: 8px;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  align-items: center;
  justify-content: center;
}
.omx-cq-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omx-cq-thumb-fallback {
  padding: 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
.omx-cq-zoom-btn {
  position: absolute;
  right: 6px;
  bottom: 6px;
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  padding: 2px 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.omx-cq-zoom-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cq-option-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.omx-cq-option-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.omx-cq-option-label {
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-cq-option-tag {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}
.omx-cq-option-desc {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.omx-cq-materials {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omx-cq-material-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.omx-cq-material-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.omx-cq-chip-btn {
  appearance: none;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  cursor: pointer;
}
.omx-cq-chip-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cq-chip-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.omx-cq-attachment-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omx-cq-attachment-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 240px;
  padding: 3px 6px 3px 4px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}
.omx-cq-attachment-thumb {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
}
.omx-cq-attachment-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-cq-attachment-remove {
  appearance: none;
  border: 0;
  padding: 0 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.omx-cq-attachment-remove:hover {
  color: var(--dsw-alias-label-primary);
}
.omx-cq-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 54px;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 19px;
  resize: vertical;
  outline: none;
}
.omx-cq-textarea:focus {
  border-color: var(--dsw-alias-brand-primary);
}
.omx-cq-error {
  flex: none;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}
.omx-cq-footer {
  flex: none;
  min-width: 0;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.omx-cq-lightbox-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--dsw-alias-bg-mask-1);
}
.omx-cq-lightbox {
  width: min(760px, calc(100vw - 40px));
  max-height: calc(100vh - 40px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  box-shadow: 0 20px 60px var(--dsw-alias-bg-mask-1);
}
.omx-cq-lightbox-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.omx-cq-lightbox-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-cq-lightbox-close {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 20px;
  line-height: 1;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  cursor: pointer;
}
.omx-cq-lightbox-close:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-cq-lightbox-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: auto;
}
.omx-cq-lightbox-img {
  width: 100%;
  max-height: 70vh;
  object-fit: contain;
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
}
.omx-cq-lightbox-desc {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}
.omx-nyi-island {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 9500;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: 0 8px 24px var(--dsw-alias-bg-mask-1);
}
.omx-nyi-island:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-nyi-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
  flex: none;
}
@media (max-width: 560px) {
  .omx-cq-card {
    padding: 12px;
    gap: 10px;
    max-height: min(74dvh, calc(100dvh - 116px));
  }
  .omx-cq-body {
    gap: 10px;
  }
  .omx-cq-grid,
  .omx-cq-grid.has-preview {
    grid-template-columns: minmax(0, 1fr);
  }
  .omx-cq-thumb {
    max-height: 152px;
  }
  .omx-cq-footer {
    flex-wrap: wrap;
  }
  .omx-nyi-island {
    bottom: 16px;
    height: 34px;
    padding: 0 14px;
  }
}

.omx-rewind-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.omx-rewind-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}
.omx-rewind-status {
  padding: 16px 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}
.omx-rewind-quote {
  border: 1px solid var(--dsw-alias-border-l2);
  border-left: 3px solid var(--dsw-alias-brand-primary);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-3);
  padding: 10px 12px;
}
.omx-rewind-quote-text {
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-rewind-quote-meta {
  margin-top: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-rewind-warn {
  border: 1px solid var(--dsw-alias-state-warn-primary);
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--dsw-alias-state-warn-label);
  border-radius: 10px;
  padding: 9px 12px;
  font-size: 12px;
  line-height: 1.5;
}
.omx-rewind-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  border-radius: 10px;
  padding: 9px 12px;
  font-size: 12px;
  line-height: 1.5;
}
.omx-rewind-card {
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  padding: 12px;
}
.omx-rewind-switch-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.omx-rewind-switch-copy {
  min-width: 0;
}
.omx-rewind-switch-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin-bottom: 3px;
}
.omx-rewind-switch-sub {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}
.omx-rewind-artifacts {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omx-rewind-artifact-item {
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3);
  padding: 8px 10px;
}
.omx-rewind-artifact-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.omx-rewind-artifact-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  min-width: 0;
  overflow-wrap: anywhere;
}
.omx-rewind-artifact-detail {
  margin-top: 3px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.omx-rewind-failed-list {
  margin: 6px 0 0;
  padding-left: 16px;
}
.omx-rewind-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  width: 100%;
}
@media (max-width: 480px) {
  .omx-rewind-footer {
    flex-direction: column-reverse;
    align-items: stretch;
  }
  .omx-rewind-footer > button {
    width: 100%;
  }
}

/* ── Composer multi-agent switcher and bottom auth-method chip ── */
.omx-cs-root {
  display: inline-flex;
  align-items: center;
  min-width: 0;
}
.omx-cs-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  min-width: 28px;
  max-width: 240px;
  padding: 0 8px;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, ease-out);
}
.omx-cs-trigger:hover:not(:disabled),
.omx-cs-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-cs-trigger:active:not(:disabled) {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
.omx-cs-trigger:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-label-primary));
  outline-offset: 2px;
}
.omx-cs-trigger:disabled {
  color: var(--dsw-alias-label-dimmed);
  opacity: 0.5;
  cursor: default;
}
.omx-cs-brand {
  width: var(--omnimux-cs-icon-size, 18px);
  height: var(--omnimux-cs-icon-size, 18px);
}
.omx-cs-brand,
.omx-cs-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
}
.omx-cs-brand svg,
.omx-cs-brand img {
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
}
.omx-cs-brand .is-dark {
  display: none;
}
body[data-ds-dark-theme] .omx-cs-brand .is-light {
  display: none;
}
body[data-ds-dark-theme] .omx-cs-brand .is-dark {
  display: block;
}
.omx-cs-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
}
.omx-cs-effort-tag {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-weight: 500;
}
html[data-omnimux-composer-density='short'] .omx-cs-effort-tag,
html[data-omnimux-composer-density='icon'] .omx-cs-effort-tag {
  display: none;
}
html[data-omnimux-composer-density='short'] .omx-cs-name {
  max-width: 96px;
}
html[data-omnimux-composer-density='icon'] .omx-cs-name {
  max-width: 72px;
}
.omx-cs-chevron {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary);
  transition: transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out);
}
.omx-cs-chevron.is-open {
  transform: rotate(180deg);
}
.omx-cs-chunk-error {
  position: fixed;
  bottom: 72px;
  right: 16px;
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  background-color: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-state-error-primary);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 18px 42px var(--dsw-alias-bg-mask-1);
  font-size: 12px;
}
.omx-cs-popover {
  position: fixed;
  z-index: 9990;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  background-color: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 18px 42px var(--dsw-alias-bg-mask-1);
  overflow: hidden;
  box-sizing: border-box;
}
.omx-cs-search-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  flex: 0 0 auto;
}
.omx-cs-search-icon {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-tertiary);
  flex: 0 0 auto;
}
.omx-cs-search-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  outline: none;
}
.omx-cs-search-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.omx-cs-icon-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  flex: 0 0 auto;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out);
}
.omx-cs-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-cs-icon-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.omx-cs-spin {
  animation: omx-cs-rotate 0.8s linear infinite;
}
@keyframes omx-cs-rotate {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.omx-cs-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  max-height: 320px;
  overflow: hidden;
}
@media (min-height: 460px) {
  .omx-cs-body {
    min-height: 220px;
  }
}
.omx-cs-rail {
  width: 46px;
  flex: 0 0 46px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 6px 4px 10px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  overflow-y: auto;
  scrollbar-width: none;
}
.omx-cs-rail::-webkit-scrollbar {
  display: none;
}
.omx-cs-rail-item {
  appearance: none;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out);
}
.omx-cs-rail-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-cs-rail-item.is-active {
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
}
.omx-cs-rail-item:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-label-primary));
  outline-offset: -2px;
}
.omx-cs-rail-dot {
  position: absolute;
  right: 4px;
  bottom: 4px;
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--dsw-alias-state-success-primary);
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-layer-2);
}
.omx-cs-pane {
  flex: 1 1 auto;
  min-width: 0;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-cs-staged {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 6px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-3);
}
.omx-cs-staged-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-cs-staged-note {
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary);
}
.omx-cs-staged-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.omx-cs-update-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  margin-bottom: 4px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1);
}
.omx-cs-update-text {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  min-width: 0;
}
.omx-cs-update-btn {
  appearance: none;
  flex: 0 0 auto;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.omx-cs-update-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cs-update-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.omx-cs-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  margin-bottom: 4px;
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.omx-cs-error-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.omx-cs-retry-btn {
  appearance: none;
  flex: 0 0 auto;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  cursor: pointer;
}
.omx-cs-model-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-cs-model-row {
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out);
}
.omx-cs-model-row:hover:not(:disabled):not(.is-locked),
.omx-cs-model-row.is-highlighted {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cs-model-row.is-selected {
  background: var(--dsw-alias-bg-layer-3);
}
.omx-cs-model-row.is-locked {
  color: var(--dsw-alias-label-dimmed);
  opacity: 0.55;
  cursor: not-allowed;
}
.omx-cs-model-row:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-label-primary));
  outline-offset: -2px;
}
.omx-cs-model-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}
.omx-cs-model-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-cs-model-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-cs-check {
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-primary);
  flex: 0 0 auto;
}
.omx-cs-empty {
  padding: 20px 12px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}
.omx-cs-setup {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 10px;
}
.omx-cs-setup-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.omx-cs-setup-desc {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-tertiary);
}
.omx-cs-setup-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omx-cs-btn {
  appearance: none;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.omx-cs-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cs-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.omx-cs-btn-primary {
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-label-primary);
}
.omx-cs-btn-primary:hover:not(:disabled) {
  opacity: 0.9;
  background: var(--dsw-alias-label-primary);
}
.omx-cs-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--dsw-alias-label-secondary);
}
.omx-cs-effort {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  flex: 0 0 auto;
}
.omx-cs-effort.is-disabled {
  opacity: 0.55;
}
.omx-cs-effort-label {
  min-width: 34px;
  font-size: 12px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.omx-cs-effort-track {
  position: relative;
  flex: 1 1 auto;
  height: 22px;
  border-radius: 9999px;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1);
  cursor: pointer;
  touch-action: none;
  overflow: hidden;
  user-select: none;
}
.omx-cs-effort.is-disabled .omx-cs-effort-track {
  cursor: default;
}
.omx-cs-effort-track:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-label-primary));
  outline-offset: 2px;
}
.omx-cs-effort-fill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: var(--omnimux-cs-effort-fill, 0px);
  border-radius: 9999px;
  background: var(--dsw-alias-label-primary);
  pointer-events: none;
}
.omx-cs-effort-dots {
  position: absolute;
  inset: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  pointer-events: none;
}
.omx-cs-effort-dot {
  width: 4px;
  height: 4px;
  border-radius: 9999px;
  background: var(--dsw-alias-label-tertiary);
}
.omx-cs-effort-dot.is-on {
  background: var(--dsw-alias-bg-base);
}
.omx-cs-effort-thumb {
  position: absolute;
  top: 50%;
  left: var(--omnimux-cs-effort-thumb, 12px);
  width: 18px;
  height: 18px;
  border-radius: 9999px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1.5px solid var(--dsw-alias-border-l2);
  transform: translate(-50%, -50%);
  pointer-events: none;
}
/* Reveal composer dock strictly when our auth-method chip is mounted and Bots local-model pill is absent */
[data-composer-seat]:not(:has([data-omx-bot-local-model="true"])) [data-composer-dock]:has([data-omx-composer-auth-chip="true"]) {
  display: flex !important;
  justify-content: flex-end;
  align-items: center;
  width: 100%;
  max-width: var(--dsh-composer-card-max-width, 712px);
  min-height: 24px;
  padding-top: 4px;
  box-sizing: border-box;
}
[data-composer-seat]:not(:has([data-omx-bot-local-model="true"])) [data-composer-dock]:has([data-omx-composer-auth-chip="true"]) > :not([data-slot="conversation.composer.dock"]) {
  display: none !important;
}
.omx-cs-auth-dock {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
}
.omx-cs-auth-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out), color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, ease-out);
}
.omx-cs-auth-trigger:hover,
.omx-cs-auth-trigger[aria-expanded="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-cs-auth-trigger:focus-visible {
  outline: 2px solid var(--omnimux-accent-ring, var(--dsw-alias-label-primary));
  outline-offset: 2px;
}
.omx-cs-auth-menu {
  position: fixed;
  z-index: 9992;
  display: flex;
  flex-direction: column;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  background-color: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 18px 42px var(--dsw-alias-bg-mask-1);
  box-sizing: border-box;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.omx-cs-auth-header {
  padding: 6px 8px 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--dsw-alias-label-tertiary);
}
.omx-cs-auth-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.omx-cs-auth-row {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.omx-cs-auth-row:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cs-auth-row:disabled {
  color: var(--dsw-alias-label-dimmed);
  opacity: 0.55;
  cursor: not-allowed;
}
.omx-cs-auth-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex: 0 0 6px;
  background: transparent;
}
.omx-cs-auth-row.is-active .omx-cs-auth-dot {
  background: var(--dsw-alias-label-primary);
}
.omx-cs-auth-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-cs-auth-badge {
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: 9999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 500;
}
.omx-cs-auth-divider {
  height: 1px;
  margin: 6px 4px;
  background: var(--dsw-alias-border-l1);
}
.omx-cs-auth-runtime {
  padding: 2px 8px 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}
.omx-cs-auth-settings {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.omx-cs-auth-settings:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omx-cs-notice {
  margin-bottom: 4px;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.omx-cs-oauth-card {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-3);
}
.omx-cs-oauth-text {
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.omx-cs-oauth-code {
  display: inline-flex;
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.omx-cs-oauth-prompt {
  display: flex;
  gap: 6px;
  align-items: center;
}
.omx-cs-oauth-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
}
.omx-cs-oauth-input:focus {
  outline: none;
  border-color: var(--dsw-alias-label-secondary);
}
.omx-cs-oauth-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.omx-cs-auth-feedback {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px 4px;
}
.omx-cs-auth-error {
  padding: 6px 8px;
  border-radius: 7px;
  background: var(--dsw-alias-interactive-bg-hover-danger);
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

`

export function injectHubStyles() {
  if (typeof document === 'undefined') return
  let styleNode = document.getElementById(STYLES_ID)
  if (!styleNode) {
    styleNode = document.createElement('style')
    styleNode.id = STYLES_ID
    document.head.appendChild(styleNode)
  }
  if (styleNode.textContent !== HUB_CSS) {
    styleNode.textContent = HUB_CSS
  }
}
