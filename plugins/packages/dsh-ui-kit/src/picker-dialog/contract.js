/**
 * OmniMux 共享选择器弹窗契约与样式单一真源（零运行期外部依赖，可在裸 Node 与浏览器中直接导入）。
 */

/** 挂到 ModalDialog 的基础类名 */
export const PICKER_DIALOG_CLASS = 'omx-pick-dialog'

/** 媒体与素材选择器的变体及根容器类名 */
export const PICKER_MEDIA_VARIANT_CLASS = 'omx-pick-dialog--media'
export const PICKER_MEDIA_ROOT_CLASS = '.omx-media-pick'

/** 布局无关的默认卡片宽度与网格间距 */
export const PICKER_CARD_WIDTH = 264
export const PICKER_GRID_GAP = 16

/** 默认 6 列高密度微卡几何（1016px） */
export const PICKER_DEFAULT_LAYOUT = Object.freeze({
  columns: 6,
  cardWidth: 156,
  gap: 16,
  leading: 0,
})

/**
 * 按几何推导弹窗宽度，返回可直接写进 CSS 的 `calc()` 表达式。
 * @param {{ columns: number, cardWidth?: number, gap?: number, leading?: number }} options
 */
export function pickerDialogWidth({
  columns,
  cardWidth = PICKER_CARD_WIDTH,
  gap = PICKER_GRID_GAP,
  leading = 0,
}) {
  const parts = []
  if (leading > 0) parts.push(`${leading}px`)
  parts.push(`${columns} * ${cardWidth}px`)
  if (columns > 1) parts.push(`${columns - 1} * ${gap}px`)
  return `calc(${parts.join(' + ')})`
}

/**
 * 计算给定布局几何对应的期望像素宽度。
 * @param {{ columns: number, cardWidth?: number, gap?: number, leading?: number }} options
 */
export function pickerExpectedWidthFromLayout({
  columns,
  cardWidth = PICKER_CARD_WIDTH,
  gap = PICKER_GRID_GAP,
  leading = 0,
}) {
  return leading + columns * cardWidth + Math.max(0, columns - 1) * gap
}

/**
 * 生成选择器弹窗外壳样式（与具体业务变体解耦）。
 * @param {{ rootClasses?: readonly string[], tabHeaderClasses?: readonly string[] }} [options]
 */
export function buildPickerDialogShellCss({
  rootClasses = [PICKER_MEDIA_ROOT_CLASS],
  tabHeaderClasses = [`.${PICKER_MEDIA_VARIANT_CLASS}`],
} = {}) {
  const bodyCapSelectors = rootClasses.map((root) => `.dshUk-Dialog-body:has(${root})`).join(',\n')
  const bodyBleedSelectors = rootClasses.map((root) => `.dshUk-Dialog-body:has(${root}) > *:last-child`).join(',\n')
  const hideHeaderSelectors = tabHeaderClasses
    .map((cls) => `${cls} .dshUk-Dialog-body > *:first-child`)
    .join(',\n')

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
`
}

/**
 * 幂等注入 `<style>` 到指定 Document。
 * @param {string} id
 * @param {string} css
 * @param {Document | null} [doc]
 */
export function injectStyleOnce(id, css, doc = (typeof document !== 'undefined' ? document : null)) {
  if (!doc || doc.getElementById(id)) return
  const style = doc.createElement('style')
  style.id = id
  style.textContent = css
  doc.head?.appendChild(style)
}

export const MODAL_CLOSE_BUTTON_STYLE_ID = 'omx-modal-close-button-styles'

export const MODAL_CLOSE_BUTTON_CSS = `.omnimux-modal-close-btn {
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
`

export function ensureModalCloseButtonStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  injectStyleOnce(MODAL_CLOSE_BUTTON_STYLE_ID, MODAL_CLOSE_BUTTON_CSS, doc)
}

export const MEDIA_PICKER_CONTRACT_STYLE_ID = 'omx-media-picker-dialog-contract'
export const MEDIA_PICKER_STYLE_ID = 'omx-media-picker-dialog-styles'

export const MEDIA_PICKER_CSS = `.${PICKER_MEDIA_VARIANT_CLASS} {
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
`

export function ensureMediaPickerStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  ensureModalCloseButtonStyles(doc)
  injectStyleOnce(
    MEDIA_PICKER_CONTRACT_STYLE_ID,
    buildPickerDialogShellCss({
      rootClasses: [PICKER_MEDIA_ROOT_CLASS],
      tabHeaderClasses: [`.${PICKER_MEDIA_VARIANT_CLASS}`],
    }),
    doc,
  )
  injectStyleOnce(MEDIA_PICKER_STYLE_ID, MEDIA_PICKER_CSS, doc)
}
