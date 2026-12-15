import { useEffect, useMemo, useRef, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import { Button, ModalDialog } from "dsh-ui-kit";
// src/picker-dialog/contract.js
/**
* OmniMux 共享选择器弹窗契约与样式单一真源（零运行期外部依赖，可在裸 Node 与浏览器中直接导入）。
*/
/** 挂到 ModalDialog 的基础类名 */
const PICKER_DIALOG_CLASS = "omx-pick-dialog";
/** 媒体与素材选择器的变体及根容器类名 */
const PICKER_MEDIA_VARIANT_CLASS = "omx-pick-dialog--media";
const PICKER_MEDIA_ROOT_CLASS = ".omx-media-pick";
/** 布局无关的默认卡片宽度与网格间距 */
const PICKER_CARD_WIDTH = 264;
const PICKER_GRID_GAP = 16;
/** 默认 6 列高密度微卡几何（1016px） */
const PICKER_DEFAULT_LAYOUT = Object.freeze({
	columns: 6,
	cardWidth: 156,
	gap: 16,
	leading: 0
});
/**
* 按几何推导弹窗宽度，返回可直接写进 CSS 的 `calc()` 表达式。
* @param {{ columns: number, cardWidth?: number, gap?: number, leading?: number }} options
*/
function pickerDialogWidth({ columns, cardWidth = 264, gap = 16, leading = 0 }) {
	const parts = [];
	if (leading > 0) parts.push(`${leading}px`);
	parts.push(`${columns} * ${cardWidth}px`);
	if (columns > 1) parts.push(`${columns - 1} * ${gap}px`);
	return `calc(${parts.join(" + ")})`;
}
/**
* 计算给定布局几何对应的期望像素宽度。
* @param {{ columns: number, cardWidth?: number, gap?: number, leading?: number }} options
*/
function pickerExpectedWidthFromLayout({ columns, cardWidth = 264, gap = 16, leading = 0 }) {
	return leading + columns * cardWidth + Math.max(0, columns - 1) * gap;
}
/**
* 生成选择器弹窗外壳样式（与具体业务变体解耦）。
* @param {{ rootClasses?: readonly string[], tabHeaderClasses?: readonly string[] }} [options]
*/
function buildPickerDialogShellCss({ rootClasses = [PICKER_MEDIA_ROOT_CLASS], tabHeaderClasses = [`.${PICKER_MEDIA_VARIANT_CLASS}`] } = {}) {
	const bodyCapSelectors = rootClasses.map((root) => `.dshUk-Dialog-body:has(${root})`).join(",\n");
	const bodyBleedSelectors = rootClasses.map((root) => `.dshUk-Dialog-body:has(${root}) > *:last-child`).join(",\n");
	const hideHeaderSelectors = tabHeaderClasses.map((cls) => `${cls} .dshUk-Dialog-body > *:first-child`).join(",\n");
	return `/* 宽度由各选择器通过弹窗自身的变体类提供；
   变量必须与消费它的 width 规则处在同一元素上，否则父元素读不到子元素的定义。此处只负责视口上限与装配 */
.${PICKER_DIALOG_CLASS} {
  width: min(92vw, var(--omnimux-pick-dialog-width, ${pickerDialogWidth({ columns: 3 })})) !important;
  max-width: 92vw !important;
}
/* 正文滚动容器由 primitive（@deepseek-ai/dsh-client-ui-primitives）提供，自带 max-height: min(56vh, 480px)；
   kit 的 contentClassName 落在其内层 _body_ 上、无法触达该容器，且组件未暴露对应 prop，
   故此处保留对 primitive 公共类名的依赖：放开上限，改由弹窗自身 80vh 统一约束。
   运行时漂移由 pnpm verify:picker 兜底告警。 */
${bodyCapSelectors} {
  max-height: none !important;
}
/* 选择器在正文内贴边：清掉 kit 内层 _body_ 的左右内边距与上间距（结构定位：正文滚动容器最后一个子元素），
   让内容区完整占满弹窗正文。 */
${bodyBleedSelectors} {
  margin-top: 0 !important;
  padding: 0 !important;
}
/* 隐藏自带的 ModalDialog 默认 Header（采用单层 Tab-as-Header 架构，避免双重 Header） */
${hideHeaderSelectors} {
  display: none !important;
}
/* 共享的 external 关闭按钮定位在弹窗右外侧（right:-50px），而底座弹窗自带 overflow: hidden 会把它裁出可视区
   （真机实测：几何在弹窗外，但元素命中测试落到遮罩层，按钮既看不见也点不到）。这里放开裁剪让共享按钮真正可见可点。 */
.${PICKER_DIALOG_CLASS} {
  overflow: visible !important;
}
/* 关闭按钮统一使用共享组件 ModalCloseButton，隐藏底座标题栏内置的 X。
   底座关闭按钮只有 CSS-module 哈希类名，故按结构定位：正文滚动容器第一个子元素（标题栏）内的按钮。 */
.${PICKER_DIALOG_CLASS} .dshUk-Dialog-body > *:first-child > button {
  display: none !important;
}
`;
}
/**
* 幂等注入 `<style>` 到指定 Document。
* @param {string} id
* @param {string} css
* @param {Document | null} [doc]
*/
function injectStyleOnce(id, css, doc = typeof document !== "undefined" ? document : null) {
	if (!doc || doc.getElementById(id)) return;
	const style = doc.createElement("style");
	style.id = id;
	style.textContent = css;
	doc.head?.appendChild(style);
}
const MODAL_CLOSE_BUTTON_STYLE_ID = "omx-modal-close-button-styles";
const MODAL_CLOSE_BUTTON_CSS = `.omnimux-modal-close-btn {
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
@media (prefers-reduced-motion: reduce) {
  .omnimux-modal-close-btn {
    transition: none;
  }
  .omnimux-modal-close-btn:hover,
  .omnimux-modal-close-btn:active {
    transform: none;
  }
}
`;
function ensureModalCloseButtonStyles(doc = typeof document !== "undefined" ? document : null) {
	injectStyleOnce(MODAL_CLOSE_BUTTON_STYLE_ID, MODAL_CLOSE_BUTTON_CSS, doc);
}
const MEDIA_PICKER_CONTRACT_STYLE_ID = "omx-media-picker-dialog-contract";
const MEDIA_PICKER_STYLE_ID = "omx-media-picker-dialog-styles";
const MEDIA_PICKER_CSS = `.${PICKER_MEDIA_VARIANT_CLASS} {
  --omnimux-pick-dialog-width: ${pickerDialogWidth(PICKER_DEFAULT_LAYOUT)};
}
${PICKER_MEDIA_ROOT_CLASS} {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 480px;
  min-height: 0;
  max-height: calc(80vh - 190px);
  box-sizing: border-box;
}
${PICKER_MEDIA_ROOT_CLASS},
${PICKER_MEDIA_ROOT_CLASS} *,
${PICKER_MEDIA_ROOT_CLASS} *::before,
${PICKER_MEDIA_ROOT_CLASS} *::after {
  box-sizing: border-box;
}
.omx-picker-header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 8px 16px;
  padding: 16px 24px 0;
}
.omx-picker-header-leading {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  padding-bottom: 6px;
}
.omx-picker-tabs {
  display: flex;
  align-items: center;
  gap: 24px;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.omx-picker-tabs::-webkit-scrollbar {
  display: none;
}
.omx-picker-tab {
  appearance: none;
  background: transparent;
  border: none;
  cursor: pointer;
  font: inherit;
  font-size: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  padding: 4px 0 10px;
  position: relative;
  transition: color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  white-space: nowrap;
}
.omx-picker-tab:hover,
.omx-picker-tab[data-active="true"] {
  color: var(--dsw-alias-label-primary);
}
.omx-picker-tab[data-active="true"] {
  font-weight: 600;
}
.omx-picker-tab[data-active="true"]::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  background: var(--dsw-alias-label-primary);
  border-radius: 2px;
}
.omx-picker-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 24px 12px;
  gap: 16px;
}
.omx-picker-hint {
  min-width: 0;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-picker-filter-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
}
.omx-picker-filter-pills::-webkit-scrollbar {
  display: none;
}
.omx-picker-pill {
  appearance: none;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-picker-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.omx-picker-pill[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  border-color: transparent;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.omx-picker-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  width: 220px;
  flex-shrink: 0;
}
.omx-picker-search-icon {
  position: absolute;
  left: 12px;
  color: var(--dsw-alias-label-tertiary);
  pointer-events: none;
  display: flex;
  align-items: center;
}
.omx-picker-search-input {
  width: 100%;
  height: 32px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: transparent;
  padding: 0 30px 0 32px;
  font-size: 13px;
  color: var(--dsw-alias-label-primary);
  outline: none;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              box-shadow var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
  box-sizing: border-box;
}
.omx-picker-search-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.omx-picker-search-input:focus {
  border-color: var(--dsw-alias-label-primary);
  box-shadow: 0 0 0 1px var(--dsw-alias-label-primary);
}
.omx-picker-search-clear {
  position: absolute;
  right: 10px;
  appearance: none;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
  padding: 2px;
  border-radius: 4px;
  display: flex;
}
.omx-picker-search-clear:hover {
  color: var(--dsw-alias-label-primary);
}
.omx-media-pick__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 24px 12px;
  min-height: 0;
}
.omx-media-pick__grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 16px;
}
.omx-picker-empty {
  border: 1px dashed var(--dsw-alias-border-l4);
  border-radius: 12px;
  min-height: 220px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  padding: 24px;
  text-align: center;
}
.omx-picker-empty p {
  margin: 0;
}
.omx-picker-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 16px;
  width: 100%;
  box-sizing: border-box;
  padding: 2px 0;
}
.omx-picker-meta {
  margin-right: auto;
  min-width: 0;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-picker-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.omx-picker-sr-only {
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
.omx-asset-pick-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  background: transparent;
  border: none;
  padding: 0;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
}
.omx-asset-pick-card__thumb {
  position: relative;
  width: 100%;
  aspect-ratio: 1 / 1;
  box-sizing: border-box;
  background: var(--dsw-alias-bg-module-platform);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  border: 1.5px solid transparent;
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-asset-pick-card:hover .omx-asset-pick-card__thumb {
  transform: translateY(-2px);
}
.omx-asset-pick-card[data-selected="true"] .omx-asset-pick-card__thumb {
  border-color: var(--dsw-alias-button-primary-fill);
}
.omx-asset-pick-card[aria-disabled="true"] {
  cursor: default;
  opacity: 0.72;
}
.omx-asset-pick-card[aria-disabled="true"]:hover .omx-asset-pick-card__thumb {
  transform: none;
}
.omx-asset-pick-card__img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.omx-asset-pick-card__placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
.omx-asset-pick-card__glyph {
  font-size: 18px;
  font-weight: 600;
  opacity: 0.6;
}
.omx-asset-pick-card__check {
  position: absolute;
  top: 8px;
  left: 8px;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
  border: 1.5px solid var(--dsw-alias-border-l4);
  background: var(--dsw-alias-bg-layer-2);
  color: transparent;
  transition: background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-asset-pick-card__check[data-selected="true"] {
  border-color: var(--dsw-alias-button-primary-fill);
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.omx-asset-pick-card__badge {
  position: absolute;
  left: 8px;
  bottom: 8px;
  z-index: 2;
  font-size: 11px;
  line-height: 16px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
}
.omx-asset-pick-card__kind {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 2;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
}
.omx-asset-pick-card__already,
.omx-asset-pick-card__missing {
  position: absolute;
  right: 8px;
  top: 8px;
  z-index: 2;
  font-size: 10px;
  line-height: 14px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-state-warn-primary);
  border: 1px solid var(--dsw-alias-border-l2);
}
.omx-asset-pick-card__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 6px;
  padding: 0 2px;
  min-width: 0;
}
.omx-asset-pick-card__title {
  font-size: 13px;
  font-weight: 600;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary);
}
.omx-asset-pick-card__meta {
  display: flex;
  align-items: center;
  min-width: 0;
}
.omx-asset-pick-card__desc {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.omx-asset-pick-card--add .omx-asset-pick-card__thumb--add {
  box-sizing: border-box;
  border: 1.5px dashed var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-layer-2);
  transition: border-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
              transform var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omx-asset-pick-card--add:hover .omx-asset-pick-card__thumb--add,
.omx-asset-pick-card--add[data-drag-over="true"] .omx-asset-pick-card__thumb--add {
  border-color: var(--dsw-alias-button-primary-fill);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-button-primary-fill);
  transform: translateY(-2px);
}
.omx-asset-pick-card__add-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  color: inherit;
}
.omx-picker-load-more {
  display: flex;
  justify-content: center;
  padding: 16px 0 8px;
}
.omx-picker-load-error {
  padding: 12px 4px 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-state-error-primary);
  text-align: center;
}
@media (max-width: 1280px) {
  .omx-picker-header {
    padding-right: 60px;
  }
}
@media (max-width: 1080px) {
  .omx-media-pick__grid {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 720px) {
  .omx-picker-toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding: 12px 16px 10px;
  }
  .omx-picker-search-wrap {
    width: 100%;
  }
  .omx-picker-header {
    padding: 14px 56px 0 16px;
  }
  .omx-media-pick__scroll {
    padding: 4px 16px 12px;
  }
  .omx-media-pick__grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }
}
@media (max-width: 480px) {
  .omx-media-pick__grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .omx-picker-footer {
    flex-wrap: wrap;
    gap: 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .omx-picker-tab,
  .omx-picker-pill,
  .omx-picker-search-input,
  .omx-asset-pick-card__thumb,
  .omx-asset-pick-card__check,
  .omx-asset-pick-card--add .omx-asset-pick-card__thumb--add {
    transition: none;
  }
  .omx-asset-pick-card:hover .omx-asset-pick-card__thumb,
  .omx-asset-pick-card--add:hover .omx-asset-pick-card__thumb--add,
  .omx-asset-pick-card--add[data-drag-over="true"] .omx-asset-pick-card__thumb--add {
    transform: none;
  }
}
`;
function ensureMediaPickerStyles(doc = typeof document !== "undefined" ? document : null) {
	ensureModalCloseButtonStyles(doc);
	injectStyleOnce(MEDIA_PICKER_CONTRACT_STYLE_ID, buildPickerDialogShellCss({
		rootClasses: [PICKER_MEDIA_ROOT_CLASS],
		tabHeaderClasses: [`.${PICKER_MEDIA_VARIANT_CLASS}`]
	}), doc);
	injectStyleOnce(MEDIA_PICKER_STYLE_ID, MEDIA_PICKER_CSS, doc);
}
// src/internal/locale.ts
/**
* Resolve UI kit default copy language from explicit locale, `<html lang>`, or navigator language.
* Falls back to Simplified Chinese when no English tag is present.
*/
function resolveKitLocale(explicit) {
	const explicitTrimmed = explicit?.trim();
	if (explicitTrimmed) return explicitTrimmed.toLowerCase().startsWith("en") ? "en" : "zh";
	const docLang = typeof document !== "undefined" ? document.documentElement?.lang?.trim() : "";
	if (docLang) return docLang.toLowerCase().startsWith("en") ? "en" : "zh";
	const navLang = typeof navigator !== "undefined" ? navigator.language?.trim() : "";
	if (navLang) return navLang.toLowerCase().startsWith("en") ? "en" : "zh";
	return "zh";
}
// src/picker-dialog/ModalCloseButton.tsx
/**
* 全局统一模态框关闭按钮 (ModalCloseButton)
* 具备 36px 正圆形、半透明浮雕背景、细腻微边框、细线几何 X 图标、柔和投影与 hover 微放大动画。
*/
function ModalCloseButton({ onClose, onClick, onCancel, placement = "external", ariaLabel, label, title, className = "", style, icon, ...rest }) {
	useEffect(() => {
		ensureModalCloseButtonStyles();
	}, []);
	const handleClick = (e) => {
		e.stopPropagation();
		onClose?.(e);
		onClick?.(e);
		onCancel?.(e);
	};
	const accessibleName = ariaLabel || label || title || (resolveKitLocale() === "en" ? "Close" : "关闭");
	return /* @__PURE__ */ jsxs("button", {
		type: "button",
		className: `omnimux-modal-close-btn is-${placement} omnimux-split-modal-close omnimux-insight-close ${className}`,
		onClick: handleClick,
		"aria-label": accessibleName,
		title: title || label,
		style,
		...rest,
		children: [" ", icon || /* @__PURE__ */ jsxs("svg", {
			width: "14",
			height: "14",
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			strokeWidth: "2.2",
			strokeLinecap: "round",
			strokeLinejoin: "round",
			"aria-hidden": "true",
			children: [/* @__PURE__ */ jsx("line", {
				x1: "18",
				y1: "6",
				x2: "6",
				y2: "18"
			}), /* @__PURE__ */ jsx("line", {
				x1: "6",
				y1: "6",
				x2: "18",
				y2: "18"
			})]
		})]
	});
}
// src/picker-dialog/PickerHeaderTabs.tsx
/**
* 单层顶栏 Tab 组件（Tab-as-Header 架构）
*/
function PickerHeaderTabs({ tabs, activeTab, onTabChange, ariaLabel, className = "omx-picker-tabs", tabClassName = "omx-picker-tab", headerClassName = "omx-picker-header", leading, extra }) {
	return /* @__PURE__ */ jsxs("div", {
		className: headerClassName,
		children: [
			leading ? /* @__PURE__ */ jsx("div", {
				className: "omx-picker-header-leading",
				children: leading
			}) : null,
			/* @__PURE__ */ jsx("div", {
				className,
				role: "tablist",
				"aria-label": ariaLabel,
				children: tabs.map((tab) => {
					const isActive = activeTab === tab.id;
					return /* @__PURE__ */ jsx("button", {
						type: "button",
						role: "tab",
						className: tabClassName,
						"data-active": isActive ? "true" : "false",
						"aria-selected": isActive ? "true" : "false",
						onClick: () => onTabChange(tab.id),
						title: tab.label,
						children: tab.label
					}, tab.id);
				})
			}),
			extra
		]
	});
}
// src/picker-dialog/PickerToolbar.tsx
/**
* 次级工具栏（左侧胶囊筛选或契约说明，右侧紧凑搜索框）
*/
function PickerToolbar({ children, className = "omx-picker-toolbar" }) {
	return /* @__PURE__ */ jsx("div", {
		className,
		children
	});
}
// src/picker-dialog/PickerFilterPills.tsx
/**
* 筛选胶囊标签组（仅 1 项或为空时不展示伪筛选栏）
*/
function PickerFilterPills({ pills, activePill, onPillChange, ariaLabel, className = "omx-picker-filter-pills", pillClassName = "omx-picker-pill" }) {
	if (!pills || pills.length < 2) return null;
	const isEn = resolveKitLocale() === "en";
	return /* @__PURE__ */ jsx("div", {
		className,
		role: "radiogroup",
		"aria-label": ariaLabel ?? (isEn ? "Filter by category" : "分类筛选"),
		children: pills.map((pill) => {
			const isActive = activePill === pill.id;
			return /* @__PURE__ */ jsx("button", {
				type: "button",
				className: pillClassName,
				"data-active": isActive ? "true" : "false",
				onClick: () => onPillChange(isActive && pill.id !== "all" ? "all" : pill.id),
				title: pill.label,
				children: pill.label
			}, pill.id);
		})
	});
}
// src/picker-dialog/PickerSearchInput.tsx
/**
* 紧凑搜索框（带图标与一键清空）
*/
function PickerSearchInput({ value, onChange, onKeyDown, placeholder, ariaLabel, clearAriaLabel, className = "omx-picker-search-wrap", inputClassName = "omx-picker-search-input", iconClassName = "omx-picker-search-icon", clearClassName = "omx-picker-search-clear" }) {
	const isEn = resolveKitLocale() === "en";
	return /* @__PURE__ */ jsxs("div", {
		className,
		children: [
			/* @__PURE__ */ jsx("span", {
				className: iconClassName,
				"aria-hidden": "true",
				children: /* @__PURE__ */ jsxs("svg", {
					width: "14",
					height: "14",
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "2",
					strokeLinecap: "round",
					strokeLinejoin: "round",
					children: [/* @__PURE__ */ jsx("circle", {
						cx: "11",
						cy: "11",
						r: "8"
					}), /* @__PURE__ */ jsx("line", {
						x1: "21",
						y1: "21",
						x2: "16.65",
						y2: "16.65"
					})]
				})
			}),
			/* @__PURE__ */ jsx("input", {
				type: "text",
				className: inputClassName,
				placeholder: placeholder ?? (isEn ? "Search…" : "搜索…"),
				value,
				onChange: (e) => onChange(e.target.value),
				onKeyDown,
				"aria-label": ariaLabel ?? (isEn ? "Search" : "搜索")
			}),
			value ? /* @__PURE__ */ jsx("button", {
				type: "button",
				className: clearClassName,
				onClick: () => onChange(""),
				"aria-label": clearAriaLabel ?? (isEn ? "Clear" : "清空"),
				children: /* @__PURE__ */ jsxs("svg", {
					width: "12",
					height: "12",
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "2",
					children: [/* @__PURE__ */ jsx("line", {
						x1: "18",
						y1: "6",
						x2: "6",
						y2: "18"
					}), /* @__PURE__ */ jsx("line", {
						x1: "6",
						y1: "6",
						x2: "18",
						y2: "18"
					})]
				})
			}) : null
		]
	});
}
// src/picker-dialog/PickerFallbackButton.tsx
/**
* 未注入宿主 ButtonComponent 时的纯语义兜底按钮（零 primitives 依赖）
*/
function PickerFallbackButton({ onClick, disabled, children }) {
	return /* @__PURE__ */ jsxs("button", {
		type: "button",
		onClick,
		disabled,
		children: [" ", children]
	});
}
// src/picker-dialog/PickerFooter.tsx
/**
* 统一选择器弹窗页脚（支持注入宿主 ButtonComponent，保持零 primitives 依赖）
*/
function PickerFooterBase({ meta, cancelLabel, confirmLabel, onCancel, onConfirm, confirmDisabled = false, busy = false, className = "omx-picker-footer", metaClassName = "omx-picker-meta", actionsClassName = "omx-picker-actions", ButtonComponent = PickerFallbackButton }) {
	const isEn = resolveKitLocale() === "en";
	const resolvedCancelLabel = cancelLabel ?? (isEn ? "Cancel" : "取消");
	const resolvedConfirmLabel = confirmLabel ?? (isEn ? "Add" : "添加");
	const Btn = ButtonComponent;
	return /* @__PURE__ */ jsxs("div", {
		className,
		children: [meta ? /* @__PURE__ */ jsx("div", {
			className: metaClassName,
			children: meta
		}) : null, /* @__PURE__ */ jsxs("div", {
			className: actionsClassName,
			children: [/* @__PURE__ */ jsx(Btn, {
				variant: "secondary",
				onClick: onCancel,
				disabled: Boolean(busy),
				children: resolvedCancelLabel
			}), /* @__PURE__ */ jsx(Btn, {
				variant: "primary",
				disabled: Boolean(confirmDisabled || busy),
				onClick: onConfirm,
				children: resolvedConfirmLabel
			})]
		})]
	});
}
/**
* 带 dsh-ui-kit Button 的默认导出封装
*/
function PickerFooter(props) {
	return /* @__PURE__ */ jsx(PickerFooterBase, {
		ButtonComponent: Button,
		...props
	});
}
// src/picker-dialog/PickerEmpty.tsx
/**
* 选择器内容空态与加载态容器（支持注入宿主 ButtonComponent，保持零 primitives 依赖）
*/
function PickerEmptyBase({ loading = false, loadingText, emptyText, action, className = "omx-picker-empty", ButtonComponent = PickerFallbackButton }) {
	const isEn = resolveKitLocale() === "en";
	return /* @__PURE__ */ jsxs("div", {
		className,
		children: [/* @__PURE__ */ jsx("p", { children: loading ? loadingText ?? (isEn ? "Loading…" : "正在加载…") : emptyText ?? (isEn ? "No items" : "暂无内容") }), !loading && action ? /* @__PURE__ */ jsx(ButtonComponent, {
			variant: "secondary",
			size: "sm",
			onClick: action.onClick,
			children: action.label
		}) : null]
	});
}
/**
* 带 dsh-ui-kit Button 的默认导出封装
*/
function PickerEmpty(props) {
	return /* @__PURE__ */ jsx(PickerEmptyBase, {
		ButtonComponent: Button,
		...props
	});
}
// src/picker-dialog/PickerAddCard.tsx
/**
* 网格首位虚线上传卡（1:1 方形虚线缩略图 + 居中加号 + 标题/副标题，支持点击与拖拽文件）
*/
function PickerAddCard({ label, desc, ariaLabel, disabled = false, onClick, onDropFiles, className = "" }) {
	const isEn = resolveKitLocale() === "en";
	const resolvedLabel = label ?? (isEn ? "Local upload" : "本地上传");
	const resolvedDesc = desc ?? (isEn ? "Click or drop file" : "点击或拖拽文件");
	const [dragOver, setDragOver] = useState(false);
	const handleDragOver = (event) => {
		if (disabled || !onDropFiles) return;
		event.preventDefault();
		event.stopPropagation();
		if (!dragOver) setDragOver(true);
	};
	const handleDragLeave = (event) => {
		if (!dragOver) return;
		event.stopPropagation();
		setDragOver(false);
	};
	const handleDrop = (event) => {
		if (disabled || !onDropFiles) return;
		event.preventDefault();
		event.stopPropagation();
		setDragOver(false);
		const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
		if (files.length > 0) onDropFiles(files);
	};
	const handleKeyDown = (event) => {
		if (disabled) return;
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			onClick?.();
		}
	};
	return /* @__PURE__ */ jsxs("article", {
		className: `omx-asset-pick-card omx-asset-pick-card--add ${className}`.trim(),
		tabIndex: disabled ? -1 : 0,
		role: "button",
		"aria-label": ariaLabel || resolvedLabel,
		"aria-disabled": disabled ? "true" : "false",
		"data-drag-over": dragOver ? "true" : "false",
		onClick: () => {
			if (!disabled) onClick?.();
		},
		onKeyDown: handleKeyDown,
		onDragOver: handleDragOver,
		onDragLeave: handleDragLeave,
		onDrop: handleDrop,
		children: [/* @__PURE__ */ jsx("div", {
			className: "omx-asset-pick-card__thumb omx-asset-pick-card__thumb--add",
			children: /* @__PURE__ */ jsx("div", {
				className: "omx-asset-pick-card__add-icon",
				children: /* @__PURE__ */ jsxs("svg", {
					width: "28",
					height: "28",
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "2",
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
					children: [/* @__PURE__ */ jsx("line", {
						x1: "12",
						y1: "5",
						x2: "12",
						y2: "19"
					}), /* @__PURE__ */ jsx("line", {
						x1: "5",
						y1: "12",
						x2: "19",
						y2: "12"
					})]
				})
			})
		}), /* @__PURE__ */ jsxs("div", {
			className: "omx-asset-pick-card__body",
			children: [/* @__PURE__ */ jsx("div", {
				className: "omx-asset-pick-card__title",
				children: resolvedLabel
			}), resolvedDesc ? /* @__PURE__ */ jsx("div", {
				className: "omx-asset-pick-card__meta",
				children: /* @__PURE__ */ jsx("span", {
					className: "omx-asset-pick-card__desc",
					children: resolvedDesc
				})
			}) : null]
		})]
	});
}
// src/picker-dialog/PickerCard.tsx
function MediaPlaceholderIcon({ mediaKind = "image" }) {
	return /* @__PURE__ */ jsx("svg", {
		width: "26",
		height: "26",
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: "1.6",
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": "true",
		children: mediaKind === "video" ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("rect", {
			x: "2",
			y: "4",
			width: "20",
			height: "16",
			rx: "2"
		}), /* @__PURE__ */ jsx("polygon", { points: "10 9 16 12 10 15 10 9" })] }) : /* @__PURE__ */ jsxs(Fragment, { children: [
			/* @__PURE__ */ jsx("rect", {
				x: "3",
				y: "3",
				width: "18",
				height: "18",
				rx: "2"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "8.5",
				cy: "8.5",
				r: "1.5"
			}),
			/* @__PURE__ */ jsx("polyline", { points: "21 15 16 10 5 21" })
		] })
	});
}
/**
* 标准 1:1 媒体微卡（支持图像与视频缩略图、勾选态、来源角标、已添加/缺失徽章、键盘可达与双击快选）
*/
function PickerCard({ item, selected = false, alreadyAdded = false, disabled = false, alreadyLabel, missingLabel, onToggle, onDoubleClick }) {
	const isEn = resolveKitLocale() === "en";
	const resolvedAlreadyLabel = alreadyLabel ?? (isEn ? "Added" : "已添加");
	const resolvedMissingLabel = missingLabel ?? (isEn ? "Missing" : "素材缺失");
	const [thumbError, setThumbError] = useState(false);
	const [mediaError, setMediaError] = useState(false);
	useEffect(() => {
		setThumbError(false);
		setMediaError(false);
	}, [item.url, item.thumbUrl]);
	const mediaKind = item.mediaKind === "video" ? "video" : "image";
	const showVideoPoster = mediaKind === "video" && Boolean(item.thumbUrl) && !thumbError;
	const showVideoElement = mediaKind === "video" && !showVideoPoster && Boolean(item.url) && !mediaError;
	const showImageElement = mediaKind !== "video" && Boolean(item.url || item.thumbUrl) && !mediaError;
	const isMissing = Boolean(item.missing) || (mediaKind === "video" ? !showVideoPoster && !showVideoElement : !showImageElement);
	const isAlready = Boolean(alreadyAdded || item.alreadyAdded);
	const locked = Boolean(disabled || item.disabled || isAlready);
	const isChecked = selected || isAlready;
	const glyph = (item.title || item.id || "?").trim().slice(0, 1).toUpperCase();
	const handleKeyDown = (event) => {
		if (locked) return;
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			onToggle(item);
		}
	};
	return /* @__PURE__ */ jsxs("article", {
		className: "omx-asset-pick-card",
		tabIndex: 0,
		role: "checkbox",
		"aria-checked": isChecked ? "true" : "false",
		"aria-disabled": locked ? "true" : "false",
		"data-selected": isChecked ? "true" : "false",
		"data-already": isAlready ? "true" : "false",
		onClick: () => {
			if (!locked) onToggle(item);
		},
		onDoubleClick: () => {
			if (!locked && onDoubleClick) onDoubleClick(item);
		},
		onKeyDown: handleKeyDown,
		children: [/* @__PURE__ */ jsxs("div", {
			className: "omx-asset-pick-card__thumb",
			children: [
				/* @__PURE__ */ jsx("span", {
					className: "omx-asset-pick-card__check",
					"data-selected": isChecked ? "true" : "false",
					"aria-hidden": "true",
					children: isChecked ? /* @__PURE__ */ jsx("svg", {
						width: "12",
						height: "12",
						viewBox: "0 0 24 24",
						fill: "none",
						stroke: "currentColor",
						strokeWidth: "3",
						strokeLinecap: "round",
						strokeLinejoin: "round",
						"aria-hidden": "true",
						children: /* @__PURE__ */ jsx("polyline", { points: "20 6 9 17 4 12" })
					}) : null
				}),
				!isMissing ? showVideoPoster ? /* @__PURE__ */ jsx("img", {
					src: item.thumbUrl,
					alt: "",
					className: "omx-asset-pick-card__img",
					loading: "lazy",
					onError: () => setThumbError(true)
				}) : showVideoElement ? /* @__PURE__ */ jsx("video", {
					src: item.url,
					className: "omx-asset-pick-card__img",
					muted: true,
					playsInline: true,
					preload: "metadata",
					onError: () => setMediaError(true)
				}) : /* @__PURE__ */ jsx("img", {
					src: item.url || item.thumbUrl,
					alt: "",
					className: "omx-asset-pick-card__img",
					loading: "lazy",
					onError: () => setMediaError(true)
				}) : /* @__PURE__ */ jsxs("div", {
					className: "omx-asset-pick-card__placeholder",
					children: [/* @__PURE__ */ jsx(MediaPlaceholderIcon, { mediaKind }), /* @__PURE__ */ jsx("span", {
						className: "omx-asset-pick-card__glyph",
						children: glyph
					})]
				}),
				mediaKind === "video" && !isMissing ? /* @__PURE__ */ jsx("span", {
					className: "omx-asset-pick-card__kind",
					"aria-hidden": "true",
					children: /* @__PURE__ */ jsx("svg", {
						width: "11",
						height: "11",
						viewBox: "0 0 24 24",
						fill: "currentColor",
						children: /* @__PURE__ */ jsx("polygon", { points: "8 5 19 12 8 19 8 5" })
					})
				}) : null,
				isMissing ? /* @__PURE__ */ jsx("span", {
					className: "omx-asset-pick-card__missing",
					children: resolvedMissingLabel
				}) : null,
				isAlready ? /* @__PURE__ */ jsx("span", {
					className: "omx-asset-pick-card__already",
					children: resolvedAlreadyLabel
				}) : null
			]
		}), /* @__PURE__ */ jsxs("div", {
			className: "omx-asset-pick-card__body",
			children: [/* @__PURE__ */ jsx("div", {
				className: "omx-asset-pick-card__title",
				title: item.title || item.id,
				children: item.title || item.id
			}), item.subtitle || item.badgeLabel ? /* @__PURE__ */ jsx("div", {
				className: "omx-asset-pick-card__meta",
				children: /* @__PURE__ */ jsx("span", {
					className: "omx-asset-pick-card__desc",
					title: item.subtitle || item.badgeLabel,
					children: item.subtitle || item.badgeLabel
				})
			}) : null]
		})]
	});
}
// src/picker-dialog/MediaPickerDialogBase.tsx
function includesCaseInsensitive(haystack, needle) {
	return Boolean(haystack && haystack.toLowerCase().includes(needle));
}
function getSelectionKey(item) {
	return item.dedupeKey || item.id;
}
function FallbackPickerDialog({ open, title, className, footer, children }) {
	if (!open) return null;
	return /* @__PURE__ */ jsxs("div", {
		role: "dialog",
		className,
		"aria-label": title,
		children: [children, footer]
	});
}
/**
* OmniMux 统一媒体/参考素材选择弹窗底座（支持注入宿主 DialogComponent 与 ButtonComponent，保持零 primitives 依赖）
*/
function MediaPickerDialogBase({ open, onClose, title, tabs, defaultTab = "all", tabsAriaLabel, items, multiple = false, maxSelect, occupied = 0, alreadyIds, toolbarHint, pills, pillsAriaLabel, searchPlaceholder, searchAriaLabel, emptyText, emptySearchText, loadError, loading = false, loadingText, showUploadCard = true, uploadLabel, uploadDesc, accept, alreadyLabel, missingLabel, closeLabel, cancelLabel, confirmLabel, selectionMetaFormatter, onConfirm, closeOnConfirm = true, quickConfirmOnDoubleClick, onUploadClick, onUploadFiles, headerLeading, headerExtra, activeTab: controlledActiveTab, onTabChange, activePill: controlledActivePill, onPillChange, searchQuery: controlledSearchQuery, onSearchQueryChange, filterItemsLocally = true, hasMore = false, loadingMore = false, loadMoreLabel, loadingMoreLabel, onLoadMore, className = "", DialogComponent = FallbackPickerDialog, ButtonComponent }) {
	const isEn = resolveKitLocale() === "en";
	const [internalActiveTab, setInternalActiveTab] = useState(defaultTab);
	const [internalActivePill, setInternalActivePill] = useState("all");
	const [internalSearchQuery, setInternalSearchQuery] = useState("");
	const [selectedKeys, setSelectedKeys] = useState([]);
	const [busy, setBusy] = useState(false);
	const fileInputRef = useRef(null);
	const wasOpenRef = useRef(false);
	const tabsRef = useRef(tabs);
	tabsRef.current = tabs;
	const selectedItemMapRef = useRef(/* @__PURE__ */ new Map());
	const activeTab = controlledActiveTab !== void 0 ? controlledActiveTab : internalActiveTab;
	const activePill = controlledActivePill !== void 0 ? controlledActivePill : internalActivePill;
	const searchQuery = controlledSearchQuery !== void 0 ? controlledSearchQuery : internalSearchQuery;
	const setActiveTab = (next) => {
		if (controlledActiveTab === void 0) setInternalActiveTab(next);
		onTabChange?.(next);
	};
	const setActivePill = (next) => {
		if (controlledActivePill === void 0) setInternalActivePill(next);
		onPillChange?.(next);
	};
	const setSearchQuery = (next) => {
		if (controlledSearchQuery === void 0) setInternalSearchQuery(next);
		onSearchQueryChange?.(next);
	};
	useEffect(() => {
		ensureMediaPickerStyles();
	}, []);
	useEffect(() => {
		if (!open) {
			wasOpenRef.current = false;
			selectedItemMapRef.current.clear();
			setBusy(false);
			return;
		}
		if (!wasOpenRef.current) {
			wasOpenRef.current = true;
			const currentTabs = tabsRef.current;
			const validTab = currentTabs.some((tab) => tab.id === defaultTab) ? defaultTab : currentTabs[0]?.id ?? "all";
			if (controlledActiveTab === void 0) setInternalActiveTab(validTab);
			if (controlledActivePill === void 0) setInternalActivePill("all");
			if (controlledSearchQuery === void 0) setInternalSearchQuery("");
			selectedItemMapRef.current.clear();
			setSelectedKeys([]);
			setBusy(false);
		}
	}, [
		open,
		defaultTab,
		controlledActiveTab,
		controlledActivePill,
		controlledSearchQuery
	]);
	useEffect(() => {
		if (!open || controlledActiveTab !== void 0) return;
		setInternalActiveTab((cur) => tabs.some((tab) => tab.id === cur) ? cur : tabs.some((tab) => tab.id === defaultTab) ? defaultTab : tabs[0]?.id ?? "all");
	}, [
		open,
		tabs,
		defaultTab,
		controlledActiveTab
	]);
	const alreadySet = useMemo(() => {
		if (!alreadyIds) return /* @__PURE__ */ new Set();
		return alreadyIds instanceof Set ? alreadyIds : new Set(alreadyIds);
	}, [alreadyIds]);
	const effectiveMax = multiple ? maxSelect !== void 0 && Number.isFinite(Number(maxSelect)) ? Math.max(0, Number(maxSelect)) : Infinity : 1;
	const effectiveOccupied = multiple ? Math.max(0, Number(occupied) || 0) : 0;
	const isItemAlready = (item) => alreadySet.has(item.id) || alreadySet.has(getSelectionKey(item)) || Boolean(item.alreadyAdded);
	const filteredItems = useMemo(() => {
		if (!filterItemsLocally) return [...items];
		const query = searchQuery.trim().toLowerCase();
		return items.filter((item) => {
			if (activeTab !== "all" && item.source !== activeTab) return false;
			if (activePill !== "all" && !includesCaseInsensitive(item.searchText, activePill.toLowerCase())) return false;
			if (!query) return true;
			return includesCaseInsensitive(item.title, query) || includesCaseInsensitive(item.subtitle, query) || includesCaseInsensitive(item.badgeLabel, query) || includesCaseInsensitive(item.searchText, query) || includesCaseInsensitive(item.id, query);
		});
	}, [
		items,
		activeTab,
		activePill,
		searchQuery,
		filterItemsLocally
	]);
	const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
	const selectedItems = useMemo(() => {
		const itemsByKey = /* @__PURE__ */ new Map();
		for (const item of items) {
			const key = getSelectionKey(item);
			if (!itemsByKey.has(key)) itemsByKey.set(key, item);
			if (selectedKeySet.has(key)) selectedItemMapRef.current.set(key, item);
		}
		const seen = /* @__PURE__ */ new Set();
		const result = [];
		for (const key of selectedKeys) {
			if (seen.has(key)) continue;
			const item = itemsByKey.get(key) || selectedItemMapRef.current.get(key);
			if (!item || isItemAlready(item)) continue;
			seen.add(key);
			result.push(item);
		}
		return result;
	}, [
		items,
		selectedKeys,
		selectedKeySet,
		alreadySet
	]);
	const remaining = Number.isFinite(effectiveMax) ? Math.max(0, effectiveMax - effectiveOccupied - selectedItems.length) : Infinity;
	const toggleItem = (item) => {
		if (isItemAlready(item)) return;
		const key = getSelectionKey(item);
		if (!multiple) {
			setSelectedKeys((prev) => {
				if (prev.length === 1 && prev[0] === key) {
					selectedItemMapRef.current.delete(key);
					return [];
				}
				selectedItemMapRef.current.clear();
				selectedItemMapRef.current.set(key, item);
				return [key];
			});
			return;
		}
		const byKey = /* @__PURE__ */ new Map();
		for (const entry of items) {
			const entryKey = getSelectionKey(entry);
			if (!byKey.has(entryKey)) byKey.set(entryKey, entry);
		}
		setSelectedKeys((prev) => {
			if (prev.includes(key)) {
				selectedItemMapRef.current.delete(key);
				return prev.filter((k) => k !== key);
			}
			const activeCount = prev.reduce((sum, k) => {
				const cached = byKey.get(k) || selectedItemMapRef.current.get(k);
				return sum + (cached && !isItemAlready(cached) ? 1 : 0);
			}, 0);
			if ((Number.isFinite(effectiveMax) ? Math.max(0, effectiveMax - effectiveOccupied - activeCount) : Infinity) <= 0) return prev;
			selectedItemMapRef.current.set(key, item);
			return [...prev, key];
		});
	};
	const commitItems = async (picked) => {
		if (busy || picked.length === 0) return;
		setBusy(true);
		try {
			await onConfirm(picked);
			if (closeOnConfirm) onClose();
		} finally {
			setBusy(false);
		}
	};
	const allowDoubleClick = quickConfirmOnDoubleClick ?? !multiple;
	const triggerFileInput = () => {
		fileInputRef.current?.click();
	};
	const handleFileInputChange = (event) => {
		const files = event.target.files ? Array.from(event.target.files) : [];
		event.target.value = "";
		if (files.length > 0) onUploadFiles?.(files);
	};
	const resolvedCloseLabel = closeLabel || (isEn ? "Close" : "关闭");
	const resolvedCancelLabel = cancelLabel || (isEn ? "Cancel" : "取消");
	const resolvedConfirmLabel = confirmLabel || (isEn ? multiple ? "Add selected" : "Use selected" : multiple ? "添加所选" : "选择");
	const resolvedAlreadyLabel = alreadyLabel || (isEn ? "Added" : "已添加");
	const resolvedMissingLabel = missingLabel || (isEn ? "Missing" : "素材缺失");
	const resolvedUploadLabel = uploadLabel || (isEn ? "Local upload" : "本地上传");
	const resolvedUploadDesc = uploadDesc ?? (isEn ? "Click or drop file" : "点击或拖拽文件");
	const resolvedSearchPlaceholder = searchPlaceholder || (isEn ? "Search references…" : "搜索参考素材…");
	const defaultMeta = (() => {
		if (selectionMetaFormatter) return selectionMetaFormatter({
			selectedCount: selectedItems.length,
			remaining,
			items: selectedItems
		});
		if (multiple) {
			if (Number.isFinite(remaining)) return isEn ? `${selectedItems.length} selected, ${remaining} left` : `已选 ${selectedItems.length} 项，还可添加 ${remaining} 项`;
			return isEn ? `${selectedItems.length} selected` : `已选 ${selectedItems.length} 项`;
		}
		const firstSelected = selectedItems[0];
		if (firstSelected) return isEn ? `Selected ${firstSelected.title || "1 item"}` : `已选 ${firstSelected.title || "1 项"}`;
		return isEn ? "Select 1 reference item" : "请选择 1 项参考素材";
	})();
	const hasSearch = searchQuery.trim().length > 0;
	const showUploadInGrid = showUploadCard && !hasSearch;
	const HostDialog = DialogComponent;
	const buttonInject = ButtonComponent ? { ButtonComponent } : {};
	const LoadMoreButton = ButtonComponent || PickerFallbackButton;
	return /* @__PURE__ */ jsx(HostDialog, {
		open,
		onClose,
		title,
		size: "lg",
		className: `${PICKER_DIALOG_CLASS} ${PICKER_MEDIA_VARIANT_CLASS} ${className}`.trim(),
		closeLabel: resolvedCloseLabel,
		footer: /* @__PURE__ */ jsx(PickerFooterBase, {
			meta: defaultMeta,
			cancelLabel: resolvedCancelLabel,
			confirmLabel: resolvedConfirmLabel,
			onCancel: onClose,
			onConfirm: () => {
				commitItems(selectedItems);
			},
			confirmDisabled: busy || selectedItems.length === 0,
			busy,
			...buttonInject
		}),
		children: /* @__PURE__ */ jsxs("div", {
			className: "omx-media-pick",
			children: [
				/* @__PURE__ */ jsx(ModalCloseButton, {
					onClose,
					placement: "external",
					ariaLabel: resolvedCloseLabel
				}),
				/* @__PURE__ */ jsx(PickerHeaderTabs, {
					tabs,
					activeTab,
					onTabChange: setActiveTab,
					leading: headerLeading,
					extra: headerExtra,
					...tabsAriaLabel ? { ariaLabel: tabsAriaLabel } : {}
				}),
				/* @__PURE__ */ jsxs(PickerToolbar, { children: [pills && pills.length >= 2 ? /* @__PURE__ */ jsx(PickerFilterPills, {
					pills,
					activePill,
					onPillChange: setActivePill,
					...pillsAriaLabel ? { ariaLabel: pillsAriaLabel } : {}
				}) : /* @__PURE__ */ jsx("div", {
					className: "omx-picker-hint",
					title: toolbarHint,
					children: toolbarHint || ""
				}), /* @__PURE__ */ jsx(PickerSearchInput, {
					value: searchQuery,
					onChange: setSearchQuery,
					placeholder: resolvedSearchPlaceholder,
					ariaLabel: searchAriaLabel || resolvedSearchPlaceholder,
					clearAriaLabel: isEn ? "Clear" : "清空"
				})] }),
				/* @__PURE__ */ jsx("input", {
					ref: fileInputRef,
					className: "omx-picker-sr-only",
					tabIndex: -1,
					"aria-hidden": "true",
					type: "file",
					multiple: Boolean(multiple),
					accept,
					onChange: handleFileInputChange
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "omx-media-pick__scroll",
					children: [
						loading ? /* @__PURE__ */ jsx(PickerEmptyBase, {
							loading: true,
							loadingText: loadingText || (isEn ? "Loading references…" : "正在加载素材…"),
							...buttonInject
						}) : hasSearch && filteredItems.length === 0 || !showUploadInGrid && filteredItems.length === 0 ? /* @__PURE__ */ jsx(PickerEmptyBase, {
							emptyText: hasSearch ? emptySearchText || (isEn ? "No matching references. Try another keyword or tab." : "未找到匹配的素材，请尝试更换关键词或分类。") : emptyText || (isEn ? "No references yet." : "暂无可选素材。"),
							...buttonInject
						}) : /* @__PURE__ */ jsxs("div", {
							className: "omx-media-pick__grid",
							children: [showUploadInGrid ? /* @__PURE__ */ jsx(PickerAddCard, {
								label: resolvedUploadLabel,
								desc: resolvedUploadDesc,
								onClick: () => {
									if (onUploadClick) onUploadClick(triggerFileInput);
									else triggerFileInput();
								},
								...onUploadFiles ? { onDropFiles: onUploadFiles } : {}
							}) : null, filteredItems.map((item) => {
								const isAlready = isItemAlready(item);
								const isSelected = selectedKeySet.has(getSelectionKey(item));
								return /* @__PURE__ */ jsx(PickerCard, {
									item,
									selected: isSelected,
									alreadyAdded: isAlready,
									disabled: !isSelected && !isAlready && multiple && Number.isFinite(remaining) && remaining <= 0,
									alreadyLabel: resolvedAlreadyLabel,
									missingLabel: resolvedMissingLabel,
									onToggle: toggleItem,
									...allowDoubleClick ? { onDoubleClick: (pickedItem) => {
										if (!isItemAlready(pickedItem)) commitItems([pickedItem]);
									} } : {}
								}, item.id);
							})]
						}),
						loadError && !loading && filteredItems.length > 0 ? /* @__PURE__ */ jsx("div", {
							className: "omx-picker-load-error",
							role: "status",
							children: loadError
						}) : null,
						hasMore && !loading && filteredItems.length > 0 ? /* @__PURE__ */ jsx("div", {
							className: "omx-picker-load-more",
							children: /* @__PURE__ */ jsx(LoadMoreButton, {
								variant: "outline",
								size: "sm",
								disabled: Boolean(loadingMore),
								onClick: () => onLoadMore?.(),
								children: loadingMore ? loadingMoreLabel || (isEn ? "Loading…" : "正在加载…") : loadMoreLabel || (isEn ? "Load more" : "加载更多")
							})
						}) : null
					]
				})
			]
		})
	});
}
// src/picker-dialog/MediaPickerDialog.tsx
/**
* OmniMux 统一媒体/参考素材选择弹窗（默认绑定 dsh-ui-kit ModalDialog 与 Button）
*/
function MediaPickerDialog(props) {
	return /* @__PURE__ */ jsx(MediaPickerDialogBase, {
		DialogComponent: ModalDialog,
		ButtonComponent: Button,
		...props
	});
}
export { MEDIA_PICKER_CONTRACT_STYLE_ID, MEDIA_PICKER_CSS, MEDIA_PICKER_STYLE_ID, MODAL_CLOSE_BUTTON_CSS, MODAL_CLOSE_BUTTON_STYLE_ID, MediaPickerDialog, MediaPickerDialogBase, ModalCloseButton, PICKER_CARD_WIDTH, PICKER_DEFAULT_LAYOUT, PICKER_DIALOG_CLASS, PICKER_GRID_GAP, PICKER_MEDIA_ROOT_CLASS, PICKER_MEDIA_VARIANT_CLASS, PickerAddCard, PickerCard, PickerEmpty, PickerEmptyBase, PickerFilterPills, PickerFooter, PickerFooterBase, PickerHeaderTabs, PickerSearchInput, PickerToolbar, buildPickerDialogShellCss, ensureMediaPickerStyles, ensureModalCloseButtonStyles, injectStyleOnce, pickerDialogWidth, pickerExpectedWidthFromLayout };

//# sourceMappingURL=picker-dialog.js.map