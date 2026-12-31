/**
 * Test-only stand-in for `dsh-ui-kit` used by the bundled render gate in
 * `inspiration-section-render.test.js`.
 *
 * The production kit is bundled from `@deepseek-ai/dsh-client-ui-primitives`,
 * whose lib imports `.module.css` files; esbuild cannot follow those into a
 * single JS bundle. The gate under test is plugin-owned — `InspirationSection`
 * decides whether to render the platform dropdown at all — so substituting the
 * kit's leaf components keeps the assertion about the plugin's own code.
 *
 * `DropdownSelect` mirrors the kit's public DOM contract where it matters:
 * the trigger is a `<button>` carrying the caller's `aria-label`,
 * `aria-haspopup="listbox"` and the option list is a `role="listbox"` sibling.
 * Shim and kit therefore expose the same query surface.
 */

import React from 'react'

const h = React.createElement

export function createPortalSafe(children, container) {
  if (typeof document === 'undefined' || typeof globalThis.__dshShimPortal !== 'function') return children
  const target = typeof container === 'function' ? (container() || document.body) : (container || document.body)
  return target ? globalThis.__dshShimPortal(children, target) : null
}

// 生产 Button 的 DOM 形状（packages/dsh-ui-kit/src/button/Button.tsx）：
// <button disabled={disabled||loading} aria-busy={loading} aria-disabled>
//   <span class="slot" aria-hidden>{icon|spinner}</span>
//   <span class="label">{children}</span></button>
// 裸文本节点会让「label span 上挂省略号」的规则在装置里匹配不到任何
// 元素（该缺陷曾连续两轮逃逸，QA 自己改 shim 才测出来）——#3166-②
// 把 label span 补齐；class 名沿用生产的语义名（css-modules 在生产
// 里是哈希名，装置断言按结构/类名语义匹配）。
// R9 补 loading 语义：生产 isDisabled = Boolean(disabled) || loading 并置
// aria-busy——InspirationPreviewModal 等确实传 loading={analyzing}，
// shim 完全吞掉会让「loading 时按钮不可点 / busy 态」在装置里不可断言。
const hasMultipleElements = (children) => {
  const count = (node) => {
    if (node == null || typeof node !== 'object') return 0
    if (React.isValidElement(node)) {
      return node.type === React.Fragment ? count(node.props?.children) : 1
    }
    if (Symbol.iterator in node) {
      let total = 0
      for (const item of node) {
        total += count(item)
        if (total >= 2) return total
      }
      return total
    }
    return 0
  }
  return count(children) >= 2
}

export const Button = React.forwardRef(function Button({ children, leadingIcon, disabled, loading, staticScale: _staticScale, shape: _shape, ...rest }, ref) {
  const multiElement = hasMultipleElements(children)
  return h(
    'button',
    {
      type: 'button',
      ref,
      disabled: Boolean(disabled) || Boolean(loading),
      'aria-busy': Boolean(loading) || undefined,
      'aria-disabled': (Boolean(disabled) || Boolean(loading)) || undefined,
      ...rest,
    },
    leadingIcon != null && !loading ? h('span', { className: 'slot', 'aria-hidden': 'true' }, leadingIcon) : null,
    children != null && children !== ''
      ? h('span', {
        className: `label${multiElement ? ' labelContents' : ''}${loading ? ' label-loading' : ''}`,
        style: multiElement ? { display: 'contents' } : undefined,
      }, children)
      : null,
  )
})

export const Divider = () => h('hr', null)

export const FilterBar = ({ filters, search, tools, ...rest }) => h('div', rest, filters, search, tools)

export const Tabs = ({ items, activeId, onChange }) => h(
  'div',
  null,
  (items || []).map((item) => h(
    'button',
    { key: item.id, type: 'button', 'data-tab': item.id, 'aria-pressed': activeId === item.id, onClick: () => onChange && onChange(item.id) },
    item.label,
  )),
)

export const SearchField = (props) => h('input', {
  type: 'search',
  'aria-label': props['aria-label'],
  value: props.value ?? '',
  // The real field reports every keystroke through `onValueChange` and applies
  // its own debounce; the shim calls back synchronously, which is what lets a
  // gate drive a search without waiting on a timer.
  onChange: (event) => props.onValueChange?.(event.target.value),
})

export const DropdownSelect = ({ value, options, className, onChange, 'aria-label': ariaLabel }) => {
  const [open, setOpen] = React.useState(false)
  const items = options || []
  const selected = items.find((option) => option.value === value)
  return h(
    'span',
    { className },
    h(
      'button',
      {
        type: 'button',
        'aria-label': ariaLabel,
        'aria-haspopup': 'listbox',
        'aria-expanded': open,
        onClick: () => setOpen((previous) => !previous),
      },
      h('span', null, selected ? selected.label : 'Select'),
    ),
    open
      ? h('ul', { role: 'listbox' }, items.map((option) => h(
        'li',
        {
          key: String(option.value),
          role: 'option',
          'aria-selected': option.value === value,
          // The kit's items call `onChange` with their value and close the menu;
          // without this a gate could read the menu but never use it.
          onClick: () => {
            onChange?.(option.value)
            setOpen(false)
          },
        },
        option.label,
      )))
      : null,
  )
}

export const ConfirmModal = ({ open = true, children, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', confirmLoading = false, onConfirm, onClose, ...rest }) => (open
  ? h(
    'div',
    { role: 'dialog', 'aria-label': typeof title === 'string' ? title : undefined, ...rest },
    typeof title === 'string' ? h('h2', null, title) : title,
    message != null ? h('p', null, message) : children,
    h('button', { type: 'button', onClick: onClose }, cancelLabel),
    h('button', { type: 'button', disabled: confirmLoading, onClick: onConfirm }, confirmLabel),
  )
  : null)

export const Badge = ({ children, variant, ...rest }) => h('span', { 'data-variant': variant, ...rest }, children)

// 生产 IconButton 同样把 children 包在 <span class="slot" aria-hidden> 里
//（loading 时换成 spinner）——裸 children 会让「按钮内部 slot」结构断言
//（如 .omnimux-rival-filter-jump 的图标承载）在装置里不可见（R9-⑥）。
export const IconButton = React.forwardRef(function IconButton({ children, disabled, loading, ...rest }, ref) { return h(
  'button',
  {
    type: 'button',
    ref,
    disabled: Boolean(disabled) || Boolean(loading),
    'aria-busy': Boolean(loading) || undefined,
    'aria-disabled': (Boolean(disabled) || Boolean(loading)) || undefined,
    ...rest,
  },
  h('span', { className: 'slot', 'aria-hidden': 'true' }, loading ? null : children),
) })

export const MediaCard = ({ children, coverNode, ...rest }) => h('div', rest, coverNode, children)

export const InputField = (props) => h('input', {
  type: props.type ?? 'text',
  'aria-label': props.label ?? props['aria-label'],
  placeholder: props.placeholder,
  value: props.value ?? '',
  readOnly: typeof props.onChange !== 'function',
  disabled: Boolean(props.disabled),
  onChange: props.onChange,
  // The kit forwards blur like any other input event, and the import dialogs
  // classify a pasted link on it; without this the shim would hide that path.
  onBlur: props.onBlur,
})

/**
 * The kit's dialog renders the caller's `footer` slot, so the shim has to as
 * well: whether the import dialog can close itself on a 202 is asserted through
 * the buttons that live only in that slot.
 *
 * `title` and `closeLabel` are rendered too, because the kit's `Modal` primitive
 * puts both in the header: without them a gate could not tell a titled dialog
 * from an untitled one, which is exactly the difference between「作品详情」and a
 * library-item preview.
 */
export const ModalDialog = ({ open, children, footer, title, closeLabel, onClose }) => (open
  ? h(
    'div',
    { role: 'dialog', 'aria-label': typeof title === 'string' ? title : undefined },
    typeof title === 'string' ? h('h2', null, title) : title,
    closeLabel
      ? h('button', { type: 'button', 'aria-label': closeLabel, onClick: onClose })
      : null,
    children,
    footer,
  )
  : null)

export const CopyButton = ({ label, className, 'aria-label': ariaLabel, title }) => h(
  'button',
  { type: 'button', className, 'aria-label': ariaLabel || label || title, title },
  label || null,
)

/**
 * Mirrors the kit's DOM contract where a gate has to read it: the real
 * `PageHeader` renders the title as an `<h1>`, the subtitle as a `<p>` and a
 * close control. The shim used to drop `title`/`subtitle` into element
 * attributes, which left "the page heading is on screen" unassertable on a
 * rendered tree.
 */
export const PageHeader = ({ title, subtitle, onClose, closeTitle, children, ...rest }) => h(
  'div',
  rest,
  typeof title === 'string' ? h('h1', null, title) : title,
  subtitle ? h('p', null, subtitle) : null,
  children,
  onClose
    ? h('button', { type: 'button', 'aria-label': closeTitle, onClick: onClose })
    : null,
)

export const EmptyState = ({ icon, title, description, action, children }) => h(
  'div',
  { className: 'dshUk-EmptyState-emptyState' },
  icon ? h('div', { className: 'dshUk-EmptyState-iconWrap' }, icon) : null,
  title ? h('h2', { className: 'dshUk-EmptyState-title' }, title) : null,
  description ? h('p', { className: 'dshUk-EmptyState-description' }, description) : null,
  action ? h('div', { className: 'dshUk-EmptyState-actions' }, action) : null,
  children,
)

export const createSidebarEntry = () => ({})

export const createWorkbenchSidebarEntry = () => (() => {})

export const createWorkbenchStageStore = () => ({})

export const createStageStore = () => ({})

// The plugin owns the open/close state; production Drawer supplies focus trapping.
export const Drawer = ({ open, title, description, children, footer, onClose, className, closable = true }) => open ? h(
  'section', { role: 'dialog', 'aria-label': typeof title === 'string' ? title : undefined, className },
  h('header', null, title, closable && h('button', { type: 'button', 'aria-label': 'Close drawer', onClick: onClose }, 'Close')),
  description && h('p', null, description), children, footer && h('footer', null, footer),
) : null
