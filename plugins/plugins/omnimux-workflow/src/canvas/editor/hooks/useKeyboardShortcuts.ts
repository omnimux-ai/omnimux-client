/**
 * Comprehensive keyboard shortcuts for OmniMux modern workflow canvas.
 *
 * Supports:
 * - V / H: Pointer / Hand pan mode toggle
 * - N: Add node popover menu
 * - A / Shift+A: Open/toggle Assets Drawer
 * - 1~6: Quick switch asset category in drawer
 * - M: Toggle minimap popover
 * - ?: Toggle shortcuts guide modal
 * - Cmd+1: Fit View
 * - Cmd+0: Reset zoom to 100%
 * - Copy / Paste / Duplicate (⌘D) / Delete (Delete/Backspace) / Select All (⌘A) / Undo (⌘Z) / Redo (⇧⌘Z)
 *
 * Editing inside inputs (INPUT/TEXTAREA/contentEditable) never triggers canvas shortcuts.
 * Three-key or non-whitelisted modifier combinations (e.g. Ctrl+Cmd+A for WeChat/QQ screenshot)
 * are strictly ignored to avoid interfering with system global hotkeys.
 */

import { useEffect } from 'react';

export interface UseKeyboardShortcutsProps {
  onCopy?: () => void;
  onPaste?: () => void;
  onSelectAll?: () => void;
  onDeleteSelected?: () => void;
  onClearSelection?: () => void;
  onDuplicate?: () => void;
  hasSelection?: boolean;
  hasNodeSelection?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onToggleAssets?: () => void;
  onToggleShortcuts?: () => void;
  onToggleMinimap?: () => void;
  onToggleAddMenu?: () => void;
  onSetPointerMode?: (mode: 'select' | 'pan') => void;
  onFitView?: () => void;
  onResetZoom?: () => void;
  onCategoryKey?: (catIndex: number) => void;
  onGroupSelected?: () => void;
  onUngroupSelected?: () => void;
  onQuickAddAtCursor?: () => void;
  onFocusNodeSearch?: () => void;
  onQuickConnect?: () => void;
  onRunSelectedNode?: () => void;
  onTidyLayout?: () => void;
  isAssetsOpen?: boolean;
  enabled?: boolean;
  delegateClipboardToNative?: boolean;
}

export type KeyboardShortcutAction =
  | 'toggleAssets'
  | 'pointerSelect'
  | 'pointerPan'
  | 'toggleAddMenu'
  | 'toggleMinimap'
  | 'toggleShortcuts'
  | 'fitView'
  | 'resetZoom'
  | 'deleteSelected'
  | 'escape'
  | 'ungroup'
  | 'group'
  | 'duplicate'
  | 'copy'
  | 'paste'
  | 'selectAll'
  | 'undo'
  | 'redo'
  | 'quickAddAtCursor'
  | 'focusNodeSearch'
  | 'quickConnect'
  | 'runSelectedNode'
  | 'tidyLayout'
  | { type: 'category'; index: number };

export function isPlatformMac(): boolean {
  if (typeof navigator === 'undefined') return true;
  return /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
}

/**
 * 严格单主修饰键校验：
 * - macOS 下：仅当按下 Meta 且未按下 Control / Alt 时为 true
 * - Win/Linux 下：仅当按下 Control 且未按下 Meta / Alt 时为 true
 * 排除任何三键修饰组合（如 Control+Command+A 截图热键、Option+Command+A 等）。
 */
export function isStrictSingleMod(
  e: { metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  isMac: boolean = isPlatformMac(),
): boolean {
  if (isMac) {
    return Boolean(e.metaKey && !e.ctrlKey && !e.altKey);
  }
  return Boolean(e.ctrlKey && !e.metaKey && !e.altKey);
}

export interface ShortcutContext {
  hasSelection?: boolean;
  hasNodeSelection?: boolean;
  isAssetsOpen?: boolean;
  hasOpenModal?: boolean;
  delegateClipboardToNative?: boolean;
}

const INTERACTIVE_TAB_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'SUMMARY', 'OPTION']);
const INTERACTIVE_TAB_ROLES = new Set([
  'button',
  'menuitem',
  'menuitemradio',
  'menuitemcheckbox',
  'tab',
  'option',
  'checkbox',
  'switch',
  'slider',
  'combobox',
  'dialog',
  'menu',
  'link',
  'textbox',
]);

function isTargetInteractiveForTab(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    role?: string | null;
    isContentEditable?: boolean;
    contentEditable?: string;
    getAttribute?: (name: string) => string | null;
    closest?: (sel: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const ceAttr = typeof el.getAttribute === 'function' ? el.getAttribute('contenteditable') : el.contentEditable;
  if (typeof ceAttr === 'string' && ceAttr !== '' && ceAttr.toLowerCase() !== 'false') {
    return true;
  }
  if (typeof el.tagName === 'string' && INTERACTIVE_TAB_TAGS.has(el.tagName.toUpperCase())) {
    return true;
  }
  const roleAttr = typeof el.getAttribute === 'function' ? el.getAttribute('role') : el.role;
  if (typeof roleAttr === 'string' && INTERACTIVE_TAB_ROLES.has(roleAttr.toLowerCase())) {
    return true;
  }
  if (typeof el.closest === 'function') {
    const selector = [
      'button',
      'a',
      'input',
      'textarea',
      'select',
      '[contenteditable]:not([contenteditable="false"])',
      '[role="button"]',
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="menuitemcheckbox"]',
      '[role="checkbox"]',
      '[role="switch"]',
      '[role="slider"]',
      '[role="combobox"]',
      '[role="option"]',
      '[role="tab"]',
      '[role="dialog"]',
      '[role="menu"]',
      '.wf-canvas-toolbar',
      '.wf-header-controls',
      '.wf-floating-selection-bar',
      '.wf-config-panel',
      '.wf-assets-drawer-root',
      '.wf-action-menu',
      '.wf-context-menu',
      '.wf-exec-queue',
      '.wf-canvas-page-header',
      '.wf-shortcuts-modal',
      '.wf-zoom-popover',
      '.wf-cursor-spawn-popover',
    ].join(', ');
    if (el.closest(selector)) return true;
  }
  return false;
}

function isOutsideCanvasFocus(target: unknown): boolean {
  const docBody = typeof document !== 'undefined' ? document.body : null;
  const docHtml = typeof document !== 'undefined' ? document.documentElement : null;
  const checkEl = (el: unknown): boolean => {
    if (!el || typeof el !== 'object') return false;
    if (el === docBody || el === docHtml) return false;
    const maybeEl = el as { tagName?: string; closest?: (sel: string) => unknown };
    if (typeof maybeEl.closest !== 'function') return false;
    const tag = typeof maybeEl.tagName === 'string' ? maybeEl.tagName.toUpperCase() : '';
    if (tag === 'BODY' || tag === 'HTML') return false;
    return !maybeEl.closest('.wf-canvas-root, .wf-canvas-editor');
  };
  if (checkEl(target)) return true;
  if (typeof document !== 'undefined' && document.activeElement) {
    if (isTargetInteractiveForTab(document.activeElement)) return true;
    if (checkEl(document.activeElement)) return true;
  }
  return false;
}

/**
 * 将原生键盘事件解析为画布动作（纯函数，易于 100% 单元测试覆盖）。
 */
export function resolveKeyboardShortcutAction(
  e: {
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    key: string;
    code?: string;
    target?: unknown;
  },
  context: ShortcutContext = {},
  isMac: boolean = isPlatformMac(),
): KeyboardShortcutAction | null {
  const target = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
  ) {
    return null;
  }

  const domModalOpen =
    typeof document !== 'undefined' &&
    Boolean(
      document.querySelector(
        '.wf-modal-overlay, [aria-modal="true"], .wf-stage-overlay[data-visible="true"], .wf-text-stage-overlay[data-visible="true"]',
      ),
    );
  if (context.hasOpenModal || domModalOpen) {
    return null;
  }

  const isMod = isStrictSingleMod(e, isMac);
  const isNoMod = !e.metaKey && !e.ctrlKey && !e.altKey;
  const keyLower = e.key.toLowerCase();
  const { hasSelection = false, hasNodeSelection = hasSelection, isAssetsOpen = false } = context;

  // Option/Alt + Shift + F: DAG 拓扑整理（macOS Option+Shift+F 产出特殊字符，需兼容 e.code）
  if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && (e.code === 'KeyF' || keyLower === 'f')) {
    return 'tidyLayout';
  }

  // Tab: 仅在画布本身聚焦（非按钮/菜单/浮层/表单控件/宿主外部栏位）时打开光标处快速新建菜单
  if (isNoMod && !e.shiftKey && e.key === 'Tab') {
    if (isTargetInteractiveForTab(e.target) || isOutsideCanvasFocus(e.target)) return null;
    return 'quickAddAtCursor';
  }

  // Cmd/Ctrl + F: 打开节点列表并聚焦搜索框
  if (isMod && !e.shiftKey && keyLower === 'f') {
    return 'focusNodeSearch';
  }

  // Cmd/Ctrl + L: 智能快速连线
  if (isMod && !e.shiftKey && keyLower === 'l') {
    return 'quickConnect';
  }

  // Cmd/Ctrl + Enter: 触发当前单选就绪节点生成
  if (isMod && !e.shiftKey && e.key === 'Enter') {
    return 'runSelectedNode';
  }

  // 1~6 数字快捷键切换抽屉分类
  if (isNoMod && !e.shiftKey && isAssetsOpen && /^[1-6]$/.test(e.key)) {
    return { type: 'category', index: parseInt(e.key, 10) };
  }

  // 'A' 或 'Shift + A' 打开/关闭资产抽屉
  if (isNoMod && keyLower === 'a') {
    return 'toggleAssets';
  }

  // 'V': 指针选择模式
  if (isNoMod && !e.shiftKey && keyLower === 'v') {
    return 'pointerSelect';
  }

  // 'H': 画布抓手平移模式
  if (isNoMod && !e.shiftKey && keyLower === 'h') {
    return 'pointerPan';
  }

  // 'N': 添加节点弹窗
  if (isNoMod && !e.shiftKey && keyLower === 'n') {
    return 'toggleAddMenu';
  }

  // 'M': 小地图开关
  if (isNoMod && !e.shiftKey && keyLower === 'm') {
    return 'toggleMinimap';
  }

  // '?' / Shift + '/': 快捷键指南浮窗
  if (isNoMod && (e.key === '?' || (e.shiftKey && e.key === '/'))) {
    return 'toggleShortcuts';
  }

  // Cmd/Ctrl + 1: 适配画布视角
  if (isMod && !e.shiftKey && e.key === '1') {
    return 'fitView';
  }

  // Cmd/Ctrl + 0: 重置缩放 100%
  if (isMod && !e.shiftKey && e.key === '0') {
    return 'resetZoom';
  }

  // Delete / Backspace: 删除选中节点
  if (isNoMod && !e.shiftKey && (e.key === 'Delete' || e.key === 'Backspace') && hasSelection) {
    return 'deleteSelected';
  }

  // Escape: 清空选择或关闭抽屉
  if (isNoMod && !e.shiftKey && e.key === 'Escape') {
    return 'escape';
  }

  // Cmd/Ctrl + Shift + G: 解组
  if (isMod && e.shiftKey && keyLower === 'g') {
    return 'ungroup';
  }

  // Cmd/Ctrl + G: 打组
  if (isMod && !e.shiftKey && keyLower === 'g') {
    return 'group';
  }

  // Cmd/Ctrl + D: 复制克隆（仅在选中节点时启用，纯连线选区不触发）
  if (isMod && !e.shiftKey && keyLower === 'd' && hasNodeSelection) {
    return 'duplicate';
  }

  // Cmd/Ctrl + C: 拷贝
  if (isMod && !e.shiftKey && keyLower === 'c') {
    return context.delegateClipboardToNative ? null : 'copy';
  }

  // Cmd/Ctrl + V: 粘贴
  if (isMod && !e.shiftKey && keyLower === 'v') {
    return context.delegateClipboardToNative ? null : 'paste';
  }

  // Cmd/Ctrl + A: 全选 (严格排他，单修饰键生效)
  if (isMod && !e.shiftKey && keyLower === 'a') {
    return 'selectAll';
  }

  // Cmd/Ctrl + Z: 撤销
  if (isMod && !e.shiftKey && keyLower === 'z') {
    return 'undo';
  }

  // Cmd/Ctrl + Shift + Z: 重做
  if (isMod && e.shiftKey && keyLower === 'z') {
    return 'redo';
  }

  return null;
}

export const useKeyboardShortcuts = ({
  onCopy,
  onPaste,
  onSelectAll,
  onDeleteSelected,
  onClearSelection,
  onDuplicate,
  hasSelection = false,
  hasNodeSelection,
  onUndo,
  onRedo,
  onToggleAssets,
  onToggleShortcuts,
  onToggleMinimap,
  onToggleAddMenu,
  onSetPointerMode,
  onFitView,
  onResetZoom,
  onCategoryKey,
  onGroupSelected,
  onUngroupSelected,
  onQuickAddAtCursor,
  onFocusNodeSearch,
  onQuickConnect,
  onRunSelectedNode,
  onTidyLayout,
  isAssetsOpen = false,
  enabled = true,
  delegateClipboardToNative = false,
}: UseKeyboardShortcutsProps) => {
  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const action = resolveKeyboardShortcutAction(
        e,
        { hasSelection, hasNodeSelection, isAssetsOpen, delegateClipboardToNative },
      );

      if (!action) return;

      e.preventDefault();

      if (typeof action === 'object' && action.type === 'category') {
        onCategoryKey?.(action.index);
        return;
      }

      switch (action) {
        case 'quickAddAtCursor':
          onQuickAddAtCursor?.();
          break;
        case 'focusNodeSearch':
          onFocusNodeSearch?.();
          break;
        case 'quickConnect':
          onQuickConnect?.();
          break;
        case 'runSelectedNode':
          onRunSelectedNode?.();
          break;
        case 'tidyLayout':
          onTidyLayout?.();
          break;
        case 'toggleAssets':
          onToggleAssets?.();
          break;
        case 'pointerSelect':
          onSetPointerMode?.('select');
          break;
        case 'pointerPan':
          onSetPointerMode?.('pan');
          break;
        case 'toggleAddMenu':
          onToggleAddMenu?.();
          break;
        case 'toggleMinimap':
          onToggleMinimap?.();
          break;
        case 'toggleShortcuts':
          onToggleShortcuts?.();
          break;
        case 'fitView':
          onFitView?.();
          break;
        case 'resetZoom':
          onResetZoom?.();
          break;
        case 'deleteSelected':
          onDeleteSelected?.();
          break;
        case 'escape':
          if (isAssetsOpen) {
            onToggleAssets?.();
          } else if (hasSelection) {
            onClearSelection?.();
          }
          break;
        case 'ungroup':
          onUngroupSelected?.();
          break;
        case 'group':
          onGroupSelected?.();
          break;
        case 'duplicate':
          onDuplicate?.();
          break;
        case 'copy':
          onCopy?.();
          break;
        case 'paste':
          onPaste?.();
          break;
        case 'selectAll':
          onSelectAll?.();
          break;
        case 'undo':
          onUndo?.();
          break;
        case 'redo':
          onRedo?.();
          break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    enabled,
    onCopy,
    onPaste,
    onSelectAll,
    onDeleteSelected,
    onClearSelection,
    onDuplicate,
    hasSelection,
    hasNodeSelection,
    onUndo,
    onRedo,
    onToggleAssets,
    onToggleShortcuts,
    onToggleMinimap,
    onToggleAddMenu,
    onSetPointerMode,
    onFitView,
    onResetZoom,
    onCategoryKey,
    onGroupSelected,
    onUngroupSelected,
    onQuickAddAtCursor,
    onFocusNodeSearch,
    onQuickConnect,
    onRunSelectedNode,
    onTidyLayout,
    isAssetsOpen,
    delegateClipboardToNative,
  ]);
};
