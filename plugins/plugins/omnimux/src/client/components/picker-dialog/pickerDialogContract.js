/**
 * 资产库 / 产品库 / 灵感库选择器的弹窗外壳契约（透传 dsh-ui-kit/picker-dialog-contract 单一真源）。
 */
import {
  PICKER_DIALOG_CLASS,
  PICKER_CARD_WIDTH,
  PICKER_GRID_GAP,
  pickerDialogWidth,
  buildPickerDialogShellCss,
  injectStyleOnce,
} from 'dsh-ui-kit/picker-dialog-contract';

export { PICKER_DIALOG_CLASS, PICKER_CARD_WIDTH, PICKER_GRID_GAP, pickerDialogWidth };

/**
 * 变体类：宽度变量必须挂在弹窗自身上。
 */
export const PICKER_DIALOG_VARIANT_CLASS = Object.freeze({
  product: 'omx-pick-dialog--product',
  assets: 'omx-pick-dialog--assets',
  inspiration: 'omx-pick-dialog--inspiration',
});

/**
 * 组装 ModalDialog 的 className（基础类 + 变体类）。
 * @param {'product' | 'assets' | 'inspiration'} kind
 */
export function pickerDialogClassName(kind) {
  const variant = PICKER_DIALOG_VARIANT_CLASS[kind];
  if (!variant) throw new Error(`unknown picker variant: ${kind}`);
  return `${PICKER_DIALOG_CLASS} ${variant}`;
}

/** 选择器各自的根类名，用于 :has() 定位正文滚动容器 */
export const PICKER_ROOT_CLASSES = Object.freeze([
  '.omx-product-pick',
  '.omx-asset-pick',
  '.omx-inspiration-pick',
]);

/** 布局几何（单一真源；验收脚本与单测都从这里取值） */
export const PICKER_LAYOUTS = Object.freeze({
  /** 产品库：顶部 Tab 单层顶栏，无左侧栏，6 列高密度微卡网格 */
  product: Object.freeze({ columns: 6, cardWidth: 156, gap: 16, leading: 0 }),
  /** 资产库：参考选择产品弹窗，顶部 Tab 单层顶栏，无左侧栏，6 列高密度微卡网格 */
  assets: Object.freeze({ columns: 6, cardWidth: 156, gap: 16, leading: 0 }),
  /** 灵感库：参考选择产品弹窗，顶部 Tab 单层顶栏，无左侧栏，6 列高密度微卡网格 */
  inspiration: Object.freeze({ columns: 6, cardWidth: 156, gap: 16, leading: 0 }),
});

/**
 * 某个选择器的期望弹窗宽度（px）
 * @param {'product' | 'assets' | 'inspiration'} kind
 */
export function pickerExpectedWidth(kind) {
  const layout = PICKER_LAYOUTS[kind];
  if (!layout) throw new Error(`unknown picker layout: ${kind}`);
  const { columns, cardWidth = PICKER_CARD_WIDTH, gap = PICKER_GRID_GAP, leading = 0 } = layout;
  return leading + columns * cardWidth + Math.max(0, columns - 1) * gap;
}

/** 只依赖外壳、与布局无关的共享样式（透传自 dsh-ui-kit/picker-dialog-contract） */
export const PICKER_DIALOG_SHELL_CSS = buildPickerDialogShellCss({
  rootClasses: PICKER_ROOT_CLASSES,
  tabHeaderClasses: Object.values(PICKER_DIALOG_VARIANT_CLASS).map((cls) => `.${cls}`),
});

const STYLE_ID = 'omx-picker-dialog-contract';

/**
 * 注入外壳样式（幂等）。
 * @param {Document | null} [doc]
 */
export function ensurePickerDialogStyles(doc = (typeof document !== 'undefined' ? document : null)) {
  injectStyleOnce(STYLE_ID, PICKER_DIALOG_SHELL_CSS, doc);
}
