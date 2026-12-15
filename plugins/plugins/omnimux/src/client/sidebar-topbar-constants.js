/**
 * Constants, attributes, SVG glyphs, and sizing tokens shared by topbar toggle chrome,
 * sidebar collapse state, and conversation ratio authority modules.
 */

export const SIDEBAR_TOGGLE_TOPBAR_ATTR = 'data-omnimux-sidebar-toggle-topbar'
export const SIDEBAR_TOGGLE_TOPBAR_HTML_ATTR = 'data-omnimux-sidebar-toggle-topbar'
export const LEFT_COLLAPSED_HTML_ATTR = 'data-omnimux-left-collapsed'
/** Marks the hidden official AppFrame toggle used as the programmatic trigger. */
export const SIDEBAR_ORIGINAL_TOGGLE_ATTR = 'data-omnimux-original-sidebar-toggle'
/** Injected topbar "new session" control (collapsed rail only). */
export const TOPBAR_NEW_SESSION_ATTR = 'data-omnimux-topbar-new-session'
/** Injected projects section header "new session" control. */
export const PROJECTS_NEW_SESSION_ATTR = 'data-omnimux-projects-new-session'
/** Injected topbar right sidebar expand button (shown when right panel is closed). */
export const TOPBAR_RIGHT_EXPAND_ATTR = 'data-omnimux-topbar-right-expand'

/** Web gutter; the macOS desktop marker reserves its native window controls. */
export const TOPBAR_TOGGLE_LEFT_PX = 8
export const TOPBAR_MACOS_INSET_PX = 84
export const TOPBAR_TOGGLE_SIZE_PX = 32
export const TOPBAR_TOGGLE_GAP_PX = 8
export const TOPBAR_TOGGLE_RIGHT_MARGIN_PX = 8
export const TOPBAR_TOGGLE_TOP_PX = 4
export const TOPBAR_DARWIN_WINDOWED_SIZE_PX = 28
export const TOPBAR_DARWIN_WINDOWED_TOP_PX = 10
export const TOPBAR_TOGGLE_Z_INDEX = 310
export const NAV_RAIL_WIDTH_FALLBACK_PX = 52

export const TOGGLE_ARIA_LABELS = Object.freeze([
  '打开侧边栏',
  '展开侧边栏',
  '收起侧边栏',
  'Open sidebar',
  'Expand sidebar',
  'Collapse sidebar',
])

export const NEW_SESSION_ARIA_LABELS = Object.freeze([
  '新建会话',
  '新会话',
  '新对话',
  '新建对话',
  'New session',
  'New Session',
  'New chat',
  'New Chat',
])

/** Shown while the sidebar is expanded (action = collapse). */
export const COLLAPSE_ICON_SVG = `<svg data-omnimux-sidebar-toggle-icon="collapse" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="6.8" y1="2.5" x2="6.8" y2="13.5"/><path d="M11.5 8h-1.3"/><path d="M11.4 6.9l-1.2 1.1 1.2 1.1"/></svg>`

/** Shown while the sidebar is collapsed (action = expand). */
export const EXPAND_ICON_SVG = `<svg data-omnimux-sidebar-toggle-icon="expand" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="9.8" y1="2.5" x2="9.8" y2="13.5"/><path d="M9.8 8h1.3"/><path d="M9.9 6.9l1.2 1.1-1.2 1.1"/></svg>`

/** Official ic_ds_new_chat_outline_16 path (ui-primitives IconNewChatOutline16). */
export const NEW_SESSION_ICON_SVG = `<svg data-omnimux-topbar-new-session-icon width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M8.00003 0.3237C3.76075 0.3237 0.32373 3.76072 0.32373 8C0.32373 9.17603 0.589121 10.2922 1.0632 11.2901L1.35291 11.8989L2.5705 11.3205L2.28079 10.7117C1.89079 9.89074 1.67301 8.97167 1.67301 8C1.67301 4.50546 4.50549 1.67298 8.00003 1.67298C11.4946 1.67298 14.3271 4.50546 14.3271 8C14.3271 11.4945 11.4946 14.327 8.00003 14.327C7.28473 14.327 6.76077 14.277 6.29621 14.1487C5.83857 14.0224 5.40441 13.8109 4.88514 13.4488C4.12569 12.919 3.03778 12.7316 2.141 13.2978L2.12682 13.307L2.11264 13.3171L1.34886 13.854L1.79659 15.188L2.86122 14.4384C3.19068 14.2305 3.68325 14.2542 4.11326 14.5539C4.72789 14.9826 5.30042 15.2724 5.93762 15.4484C6.56803 15.6224 7.22776 15.6763 8.00003 15.6763C12.2393 15.6763 15.6763 12.2393 15.6763 8C15.6763 3.76072 12.2393 0.3237 8.00003 0.3237ZM7.32033 4.82535V7.32536H4.82538V8.67464H7.32033V11.1747H8.6696V8.67464H11.1747V7.32536H8.6696V4.82535H7.32033Z" fill="currentColor"/></svg>`

/** Right sidebar expand icon (the "展开右侧侧边栏" glyph). */
export const RIGHT_EXPAND_ICON_SVG = `<svg data-omnimux-right-expand-icon width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect x="1.5" y="2" width="13" height="12" rx="2.5" stroke="currentColor" stroke-width="1.5"/><rect x="10.5" y="3.25" width="2.75" height="9.5" rx="1" fill="currentColor" stroke="none"/></svg>`

/** Rail narrower than this while expanded is a poisoned reading, never a layout. */
export const LEFT_RAIL_MIN_PX = 64

/**
 * `<html>` marker owned by `conversation-collapse.js` (the middle-pane collapse).
 * Read-only here: this file must not import that module, which owns the state —
 * the coupling the module's hard-constraint test forbids.
 */
export const CONVERSATION_COLLAPSED_MARKER = 'data-omnimux-conversation-collapsed'

/** Published before the shell exposes an authored split; also the CSS fallback. */
export const CONVERSATION_WIDTH_FALLBACK_PX = 380

/**
 * 展开态左栏基线兜底（外壳 `SIDEBAR_DEFAULT`）。
 * 数值与 `workbench/geometry.js` 的 `WORKBENCH_LEFT_RAIL_EXPANDED_FALLBACK_PX` 一致；
 * 本模块按硬约束不得依赖 workbench 几何模块（其传递依赖 conversation-collapse.js）。
 */
export const CONVERSATION_RAIL_BASELINE_FALLBACK_PX = 280

/** Marker on <html> while plugin-owned capture drag of the rightbar divider is active. */
export const PLUGIN_RIGHTBAR_DRAGGING_ATTR = 'data-omnimux-rightbar-dragging'
