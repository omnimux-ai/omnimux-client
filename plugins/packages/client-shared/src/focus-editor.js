/**
 * 原生 composer 输入框聚焦。
 *
 * 独立成模块（零依赖）的原因：附件导轨、提交桥接与灵感探索都依赖同一组选区目标，
 * 避免各处拷贝选择器字面量或为了一个 DOM 查询引入重型组件。
 */
/**
 * 原生 composer 输入框选择器。导轨的选区捕获与聚焦取同一组候选，避免两处字面量漂移。
 */
export const COMPOSER_EDITOR_SELECTOR = [
  '[data-composer-card] [contenteditable="true"]',
  '[data-lexical-editor="true"]',
  '[data-composer-input="true"]',
  'div[role="textbox"][contenteditable="true"]',
].join(', ');

/**
 * 显式作用域缺失时不回退到其他会话；无参数调用保留既有全局入口。
 * 兼容 Window / Document 类 scope，其余 scope 必须是已连接的 DOM 节点。
 * @param {ParentNode | Window | null} [root]
 * @param {FocusOptions} [options]
 */
export function focusEditorElement(root, options = { preventScroll: true }) {
  const scope = arguments.length === 0
    ? (typeof document === 'undefined' ? null : document)
    : root;
  if (!scope) return;
  const container = scope.document ?? scope;
  if (!container || typeof container.querySelector !== 'function') return;
  const isConnected = container.nodeType === 9
    ? (typeof container.isConnected === 'boolean' ? container.isConnected : Boolean(container.documentElement))
    : Boolean(container.isConnected);
  if (!isConnected) return;
  const editor = container.querySelector(COMPOSER_EDITOR_SELECTOR);
  editor?.focus({ preventScroll: true, ...options });
}
