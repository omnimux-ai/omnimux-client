/**
 * FloatingTopPill — 节点上方唯一胶囊操作栏。
 *
 * 声明式 actions：主区在左、次区在右；同构时主/次间加竖分割线，
 * 混排文字按钮与纯图标按钮时在两者边界加竖分割线；
 * 支持带 menuItems 的下拉动作菜单（Portal 渲染、键盘导航、视口夹取与底边翻转）；
 * 超 maxWidth 时次区与尾部主区折进「更多」，并内联展开溢出项的子菜单项。
 * 空 actions / visible=false 不渲染。
 */

import React, { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react';
import { useCanvasZoom, useOptionalCanvasStoreApi } from '../hooks/useCanvasZoom';
import { useT } from '../../i18n';
import { inverseScaleForZoom } from '../utils/nodeVisualMath';
import {
  DEFAULT_PILL_MAX_WIDTH,
  buildFloatingPillSegments,
  hasVisiblePillLabel,
  partitionToolbarActions,
  type ToolbarSection,
} from '../utils/nodeToolbarLogic';
import { computePillClampShift, computePillHorizontalClampShift } from '../utils/pillClamp';
import { useCanvasDismissLayer } from '../utils/canvasDismissLayer.ts';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';

export interface FloatingPillMenuItem {
  key: string;
  label: React.ReactNode;
  icon?: React.ComponentType<{ size?: number; className?: string }> | React.ReactNode;
  disabled?: boolean;
  title?: string;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Optional cascading submenu items rendered in an opaque L2 flyout portal. */
  subItems?: FloatingPillMenuItem[];
  /** Optional custom content inside the flyout submenu (e.g. 5x5 grid picker). */
  customSubContent?: React.ReactNode | ((helpers: { closeMenus: () => void }) => React.ReactNode);
  /** Render a hairline divider above this menu item. */
  dividerBefore?: boolean;
}

export interface FloatingPillAction {
  key: string;
  /** 可见短文案；缺省时胶囊只渲染图标，读屏走 title / aria-label。 */
  label?: React.ReactNode;
  icon?: React.ComponentType<{ size?: number; className?: string }> | React.ReactNode;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** 可选下拉子菜单项；提供后点击触发按钮展开菜单而非直接执行。 */
  menuItems?: FloatingPillMenuItem[];
  /** Optional custom footer content inside the action dropdown portal. */
  menuCustomContent?: React.ReactNode;
  section?: ToolbarSection;
  variant?: 'default' | 'primary' | 'success';
  disabled?: boolean;
  title?: string;
  className?: string;
}

export interface FloatingTopPillProps {
  actions?: FloatingPillAction[];
  visible?: boolean;
  /** 折叠预算（不是视觉夹取宽度）：超出预算的次区/尾部主区动作折进「更多」。 */
  maxWidth?: number;
  children?: React.ReactNode;
  inverseScale?: number;
  topOffset?: number;
  className?: string;
  style?: React.CSSProperties;
  /** 菜单（动作下拉或更多菜单）开关态变更通知，供宿主保活 hover-only 工具栏。 */
  onMenuOpenChange?: (open: boolean) => void;
}

const MENU_EDGE_GAP = 8;
const MENU_TRIGGER_GAP = 6;

function renderIcon(icon: FloatingPillAction['icon']) {
  if (!icon) return null;
  if (React.isValidElement(icon)) return icon;
  const IconComp = icon as React.ComponentType<{ size?: number; className?: string }>;
  return <IconComp size={13} className="wf-floating-top-pill__icon" />;
}

function measureOuterWidth(el: HTMLElement | null): number {
  if (!el) return 0;
  const base = el.offsetWidth ?? 0;
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return base;
  const computed = window.getComputedStyle(el);
  const ml = Number.parseFloat(computed.marginLeft) || 0;
  const mr = Number.parseFloat(computed.marginRight) || 0;
  return base + ml + mr;
}

function actionClassName(
  action: Pick<FloatingPillAction, 'variant' | 'className'>,
  isOpen = false,
): string {
  return [
    'wf-floating-top-pill__btn',
    action.variant === 'primary' ? 'wf-floating-top-pill__btn--primary' : '',
    action.variant === 'success' ? 'wf-floating-top-pill__btn--success' : '',
    isOpen ? 'wf-floating-top-pill__btn--open' : '',
    action.className || '',
  ]
    .filter(Boolean)
    .join(' ');
}

function computeClampedSubmenuPosition(
  itemRect: DOMRect,
  submenuWidth: number,
  submenuHeight: number,
): { top: number; left: number; transformOrigin: string } {
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 720;
  const rightLeft = itemRect.right + 4;
  const fitsRight = rightLeft + submenuWidth <= viewportW - MENU_EDGE_GAP;
  const leftFlip = itemRect.left - submenuWidth - 4;
  const left = fitsRight
    ? rightLeft
    : (leftFlip >= MENU_EDGE_GAP ? leftFlip : Math.max(MENU_EDGE_GAP, viewportW - submenuWidth - MENU_EDGE_GAP));
  const maxTop = Math.max(MENU_EDGE_GAP, viewportH - submenuHeight - MENU_EDGE_GAP);
  const top = Math.max(MENU_EDGE_GAP, Math.min(itemRect.top - 4, maxTop));
  return { top, left, transformOrigin: fitsRight ? 'top left' : 'top right' };
}

function computeClampedMenuPosition(
  triggerRect: DOMRect,
  menuWidth: number,
  menuHeight: number,
): { top: number; left: number; transformOrigin: string } {
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 720;
  const maxLeft = Math.max(MENU_EDGE_GAP, viewportW - menuWidth - MENU_EDGE_GAP);
  const left = Math.min(Math.max(MENU_EDGE_GAP, triggerRect.left), maxLeft);
  const belowTop = triggerRect.bottom + MENU_TRIGGER_GAP;
  const fitsBelow = belowTop + menuHeight <= viewportH - MENU_EDGE_GAP;
  const aboveTop = triggerRect.top - menuHeight - MENU_TRIGGER_GAP;
  if (!fitsBelow && aboveTop >= MENU_EDGE_GAP) {
    return { top: aboveTop, left, transformOrigin: 'bottom left' };
  }
  const top = Math.max(MENU_EDGE_GAP, Math.min(belowTop, Math.max(MENU_EDGE_GAP, viewportH - menuHeight - MENU_EDGE_GAP)));
  return { top, left, transformOrigin: 'top left' };
}

function handleMenuKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
  );
  if (items.length === 0) return;
  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    event.stopPropagation();
    const next = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    items[next]?.focus();
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    event.stopPropagation();
    const prev = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
    items[prev]?.focus();
  } else if (event.key === 'Home') {
    event.preventDefault();
    event.stopPropagation();
    items[0]?.focus();
  } else if (event.key === 'End') {
    event.preventDefault();
    event.stopPropagation();
    items[items.length - 1]?.focus();
  }
}

const MeasurePillButton: React.FC<{
  action: FloatingPillAction;
}> = ({ action }) => {
  const hasMenu = Array.isArray(action.menuItems) && action.menuItems.length > 0;
  return (
    <button
      type="button"
      className={actionClassName(action, false)}
      disabled={action.disabled}
      tabIndex={-1}
      data-pill-measure-key={action.key}
    >
      {renderIcon(action.icon)}
      {action.label ? <span>{action.label}</span> : null}
      {hasMenu ? (
        <ChevronDown size={12} className="wf-floating-top-pill__chevron" aria-hidden="true" />
      ) : null}
    </button>
  );
};

const PillButton: React.FC<{
  action: FloatingPillAction;
  measureKey?: string;
  isOpen?: boolean;
  onTriggerMenu?: (action: FloatingPillAction, event: React.MouseEvent<HTMLButtonElement>) => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}> = ({ action, measureKey, isOpen = false, onTriggerMenu, buttonRef }) => {
  const hasMenu = Array.isArray(action.menuItems) && action.menuItems.length > 0;
  return (
    <button
      ref={buttonRef}
      type="button"
      className={actionClassName(action, isOpen)}
      onClick={hasMenu ? (event) => onTriggerMenu?.(action, event) : action.onClick}
      disabled={action.disabled}
      title={action.title}
      aria-label={action.title ? action.title : undefined}
      aria-haspopup={hasMenu ? 'menu' : undefined}
      aria-expanded={hasMenu ? isOpen : undefined}
      data-pill-measure-key={measureKey ?? action.key}
      data-pill-action-key={measureKey ? undefined : action.key}
    >
      {renderIcon(action.icon)}
      {action.label ? <span>{action.label}</span> : null}
      {hasMenu ? (
        <ChevronDown
          size={12}
          className={`wf-floating-top-pill__chevron${isOpen ? ' wf-floating-top-pill__chevron--open' : ''}`}
          aria-hidden="true"
        />
      ) : null}
    </button>
  );
};

const EMPTY_ACTIONS: FloatingPillAction[] = [];

export const FloatingTopPill: React.FC<FloatingTopPillProps> = ({
  actions,
  visible = true,
  maxWidth = DEFAULT_PILL_MAX_WIDTH,
  children,
  inverseScale: externalInverseScale,
  topOffset = 30,
  className = '',
  style,
  onMenuOpenChange,
}) => {
  const t = useT();
  const zoom = useCanvasZoom();
  const flowStore = useOptionalCanvasStoreApi();
  const calculatedInverseScale = useMemo(() => inverseScaleForZoom(zoom), [zoom]);
  const inverseScale = externalInverseScale ?? calculatedInverseScale;

  const measureRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const clampShiftRef = useRef(0);
  const clampShiftXRef = useRef(0);
  const [clampShift, setClampShift] = useState(0);
  const [clampShiftX, setClampShiftX] = useState(0);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const actionBtnRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const activeActionBtnRef = useRef<HTMLButtonElement | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const subMenuRef = useRef<HTMLDivElement | null>(null);
  const subTriggerRef = useRef<HTMLButtonElement | null>(null);
  const subFocusRafRef = useRef<number | null>(null);

  const [overflowKeys, setOverflowKeys] = useState<string[]>([]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [openSubItemKey, setOpenSubItemKey] = useState<string | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; transformOrigin: string } | null>(null);
  const [actionMenuPos, setActionMenuPos] = useState<{ top: number; left: number; transformOrigin: string } | null>(null);
  const [subMenuPos, setSubMenuPos] = useState<{ top: number; left: number; transformOrigin: string } | null>(null);

  const list = actions ?? EMPTY_ACTIONS;
  const overflowSet = useMemo(() => new Set(overflowKeys), [overflowKeys]);
  const visibleActions = useMemo(() => list.filter((action) => !overflowSet.has(action.key)), [list, overflowSet]);
  const overflowActions = useMemo(() => list.filter((action) => overflowSet.has(action.key)), [list, overflowSet]);
  const openAction = openMenuKey ? visibleActions.find((action) => action.key === openMenuKey) : undefined;
  const openMenuItems = openAction?.menuItems ?? [];
  const hasValidOpenMenu = Boolean(openAction && openMenuItems.length > 0);
  const hasValidMoreMenu = Boolean(moreOpen && overflowActions.length > 0);
  const submenuSearchItems = useMemo(() => {
    if (hasValidOpenMenu) return openMenuItems;
    if (hasValidMoreMenu) {
      return overflowActions.flatMap((action) => (Array.isArray(action.menuItems) ? action.menuItems : []));
    }
    return [];
  }, [hasValidMoreMenu, hasValidOpenMenu, openMenuItems, overflowActions]);
  const activeSubItem = openSubItemKey
    ? submenuSearchItems.find(
        (item) => item.key === openSubItemKey && ((Array.isArray(item.subItems) && item.subItems.length > 0) || Boolean(item.customSubContent)),
      )
    : undefined;
  const activeSubItems = activeSubItem?.subItems ?? [];
  const hasValidSubMenu = Boolean((hasValidOpenMenu || hasValidMoreMenu) && activeSubItem && (activeSubItems.length > 0 || activeSubItem.customSubContent));
  const anyMenuOpen = Boolean(visible && (hasValidMoreMenu || hasValidOpenMenu || hasValidSubMenu));

  useEffect(() => () => {
    if (subFocusRafRef.current !== null) {
      cancelAnimationFrame(subFocusRafRef.current);
      subFocusRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    onMenuOpenChange?.(anyMenuOpen);
  }, [anyMenuOpen, onMenuOpenChange]);

  useEffect(() => () => {
    onMenuOpenChange?.(false);
  }, [onMenuOpenChange]);

  useLayoutEffect(() => {
    if (children || list.length === 0) {
      setOverflowKeys([]);
      return;
    }

    const measure = () => {
      const root = measureRef.current;
      if (!root) return;
      const specs = list.map((action) => {
        const el = root.querySelector(`[data-pill-measure-key="${action.key}"]`) as HTMLElement | null;
        return {
          id: action.key,
          section: (action.section ?? 'secondary') as ToolbarSection,
          width: el?.offsetWidth ?? 0,
          hasLabel: hasVisiblePillLabel(action.label),
        };
      });
      const moreEl = root.querySelector('[data-pill-measure-key="__more__"]') as HTMLElement | null;
      const dividerEl = root.querySelector('[data-pill-measure-divider]') as HTMLElement | null;
      const result = partitionToolbarActions(specs, {
        maxWidth,
        moreWidth: moreEl?.offsetWidth ?? 0,
        dividerWidth: measureOuterWidth(dividerEl),
        gap: 0,
      });
      const nextKeys = result.overflow.map((item) => item.id);
      setOverflowKeys((prev) => (prev.join('|') === nextKeys.join('|') ? prev : nextKeys));
    };

    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (measureRef.current && observer) observer.observe(measureRef.current);

  return () => observer?.disconnect();
  }, [children, list, maxWidth]);

  useLayoutEffect(() => {
    if (!visible) {
      setMoreOpen(false);
      setOpenMenuKey(null);
      setOpenSubItemKey(null);
      setMenuPos(null);
      setActionMenuPos(null);
      setSubMenuPos(null);
      return;
    }
    if (moreOpen && overflowActions.length === 0) {
      setMoreOpen(false);
      setOpenSubItemKey(null);
      setMenuPos(null);
      setSubMenuPos(null);
    } else if (!moreOpen) {
      setMenuPos(null);
      if (!openMenuKey) {
        setOpenSubItemKey(null);
        setSubMenuPos(null);
      }
    }
    if (openMenuKey && !hasValidOpenMenu) {
      setOpenMenuKey(null);
      setOpenSubItemKey(null);
      setActionMenuPos(null);
      setSubMenuPos(null);
    } else if (!openMenuKey) {
      setActionMenuPos(null);
      if (!moreOpen) {
        setOpenSubItemKey(null);
        setSubMenuPos(null);
      }
    }
    if (openSubItemKey && !hasValidSubMenu) {
      setOpenSubItemKey(null);
      setSubMenuPos(null);
    } else if (!openSubItemKey) {
      setSubMenuPos(null);
    }
  }, [visible, moreOpen, openMenuKey, openSubItemKey, overflowActions.length, hasValidOpenMenu, hasValidSubMenu]);

  // Clamp portal menu position against live viewport after mount so tall menus flip upward cleanly.
  useLayoutEffect(() => {
    if (!hasValidMoreMenu || !moreBtnRef.current || !moreMenuRef.current) return;
    const triggerRect = moreBtnRef.current.getBoundingClientRect();
    const menuEl = moreMenuRef.current;
    const next = computeClampedMenuPosition(triggerRect, menuEl.offsetWidth || 156, menuEl.offsetHeight || 120);
    setMenuPos(next);
    const firstItem = menuEl.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    firstItem?.focus();
  }, [hasValidMoreMenu, overflowKeys]);

  useLayoutEffect(() => {
    if (!hasValidOpenMenu || !openMenuKey) return;
    const triggerEl = actionBtnRefs.current.get(openMenuKey) ?? null;
    activeActionBtnRef.current = triggerEl;
    if (!triggerEl || !actionMenuRef.current) return;
    const menuEl = actionMenuRef.current;
    const next = computeClampedMenuPosition(
      triggerEl.getBoundingClientRect(),
      menuEl.offsetWidth || 156,
      menuEl.offsetHeight || 120,
    );
    setActionMenuPos(next);
    const firstItem = menuEl.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    firstItem?.focus();
  }, [hasValidOpenMenu, openMenuKey]);

  useLayoutEffect(() => {
    if (!hasValidSubMenu || !subTriggerRef.current || !subMenuRef.current) return;
    const menuEl = subMenuRef.current;
    setSubMenuPos(computeClampedSubmenuPosition(
      subTriggerRef.current.getBoundingClientRect(),
      menuEl.offsetWidth || 156,
      menuEl.offsetHeight || 120,
    ));
  }, [hasValidSubMenu, openSubItemKey]);

  useCanvasDismissLayer({
    open: Boolean(visible && hasValidMoreMenu),
    containsTarget: (target) => {
      if (moreBtnRef.current?.contains(target)) return true;
      if (moreMenuRef.current?.contains(target)) return true;
      if (subMenuRef.current?.contains(target)) return true;
      return false;
    },
    onDismiss: () => {
      setOpenSubItemKey(null);
      setMoreOpen(false);
    },
    returnFocusRef: moreBtnRef,
  });

  useCanvasDismissLayer({
    open: Boolean(visible && hasValidOpenMenu),
    containsTarget: (target) => {
      const triggerEl = openMenuKey ? actionBtnRefs.current.get(openMenuKey) : null;
      if (triggerEl?.contains(target)) return true;
      if (actionMenuRef.current?.contains(target)) return true;
      if (subMenuRef.current?.contains(target)) return true;
      return false;
    },
    onDismiss: () => {
      setOpenSubItemKey(null);
      setOpenMenuKey(null);
    },
    returnFocusRef: activeActionBtnRef,
  });

  useCanvasDismissLayer({
    open: Boolean(visible && hasValidSubMenu),
    containsTarget: (target) => {
      if (subTriggerRef.current?.contains(target)) return true;
      if (subMenuRef.current?.contains(target)) return true;
      if (actionMenuRef.current?.contains(target)) return true;
      if (moreMenuRef.current?.contains(target)) return true;
      return false;
    },
    onDismiss: () => setOpenSubItemKey(null),
    returnFocusRef: subTriggerRef,
  });

  // Close menus on window resize so portals do not drift away from triggers.
  useEffect(() => {
    if (!anyMenuOpen) return;
    const onResize = () => {
      setMoreOpen(false);
      setOpenMenuKey(null);
    };
    window.addEventListener('resize', onResize);

  return () => window.removeEventListener('resize', onResize);
  }, [anyMenuOpen]);

  // Keep refs aligned with committed DOM shifts so consecutive measurements subtract the real applied offset.
  useLayoutEffect(() => {
    clampShiftRef.current = clampShift;
    clampShiftXRef.current = clampShiftX;
  }, [clampShift, clampShiftX]);

  // 视口边界保护：胶囊不得被 .react-flow 的 overflow 裁掉（Issue #3604, #1510）。
  // 用「未加偏移的位置」反推，避免测量到已偏移的位置后反复归零或自激。
  useLayoutEffect(() => {
    if (!visible) {
      setClampShift((prev) => (prev === 0 ? prev : 0));
      setClampShiftX((prev) => (prev === 0 ? prev : 0));
      return;
    }
    let rafId: number | null = null;
    const measure = () => {
      const el = rootRef.current;
      if (!el) return;
      const boundary = el.closest('.react-flow') as HTMLElement | null;
      if (!boundary) {
        setClampShift((prev) => (prev === 0 ? prev : 0));
        setClampShiftX((prev) => (prev === 0 ? prev : 0));
        return;
      }
      const pillRect = el.getBoundingClientRect();
      const boundaryRect = boundary.getBoundingClientRect();
      const pillTop = pillRect.top;
      const unclampedTop = pillTop - clampShiftRef.current * zoom;
      const shift = computePillClampShift({
        pillTop: unclampedTop,
        boundaryTop: boundaryRect.top,
        zoom,
      });
      setClampShift((prev) => (Math.abs(prev - shift) < 0.5 ? prev : shift));

      const nodeEl = el.closest('.react-flow__node') ?? el.parentElement;
      const nodeRect = nodeEl?.getBoundingClientRect();
      const unclampedLeft = pillRect.left - clampShiftXRef.current * zoom;
      const unclampedRight = pillRect.right - clampShiftXRef.current * zoom;
      const shiftX = computePillHorizontalClampShift({
        pillLeft: unclampedLeft,
        pillRight: unclampedRight,
        boundaryLeft: boundaryRect.left,
        boundaryRight: boundaryRect.right,
        nodeLeft: nodeRect && nodeRect.width > 0 ? nodeRect.left : undefined,
        nodeRight: nodeRect && nodeRect.width > 0 ? nodeRect.right : undefined,
        zoom,
      });
      setClampShiftX((prev) => (Math.abs(prev - shiftX) < 0.5 ? prev : shiftX));
    };
    const scheduleMeasure = () => {
      if (typeof requestAnimationFrame === 'undefined') {
        measure();
        return;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        measure();
      });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const boundary = rootRef.current?.closest('.react-flow') as HTMLElement | null;
    if (observer) {
      if (rootRef.current) observer.observe(rootRef.current);
      if (boundary) observer.observe(boundary);
    }
    window.addEventListener('resize', measure);

    const ownerNodeId = rootRef.current?.closest('.react-flow__node')?.getAttribute('data-id') ?? null;
    const readOwnerPos = (state: { nodeLookup?: Map<string, { internals?: { positionAbsolute?: { x: number; y: number } }; position?: { x: number; y: number } }> }) => {
      if (!ownerNodeId || !state.nodeLookup || typeof state.nodeLookup.get !== 'function') return undefined;
      const entry = state.nodeLookup.get(ownerNodeId);
      return entry?.internals?.positionAbsolute ?? entry?.position;
    };
    let unsubscribeStore: (() => void) | undefined;
    if (flowStore) {
      const initialState = flowStore.getState();
      let prevTx = initialState.transform?.[0];
      let prevTy = initialState.transform?.[1];
      const initialPos = readOwnerPos(initialState);
      let prevNodeX = initialPos?.x;
      let prevNodeY = initialPos?.y;
      unsubscribeStore = flowStore.subscribe((nextState) => {
        const nextTx = nextState.transform?.[0];
        const nextTy = nextState.transform?.[1];
        const nextPos = readOwnerPos(nextState);
        const nextNodeX = nextPos?.x;
        const nextNodeY = nextPos?.y;
        if (nextTx === prevTx && nextTy === prevTy && nextNodeX === prevNodeX && nextNodeY === prevNodeY) {
          return;
        }
        prevTx = nextTx;
        prevTy = nextTy;
        prevNodeX = nextNodeX;
        prevNodeY = nextNodeY;
        scheduleMeasure();
      });
    }

  return () => {
      if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(rafId);
      }
      unsubscribeStore?.();
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [visible, zoom, list, topOffset, overflowKeys, flowStore]);

  const portalContainer = rootRef.current?.closest('.wf-canvas-root') ?? (typeof document !== 'undefined' ? document.body : null);
  const handleToggleActionMenu = useCallback(
    (action: FloatingPillAction, event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      if (action.disabled) return;
      const rect = event.currentTarget.getBoundingClientRect();
      activeActionBtnRef.current = event.currentTarget;
      setMoreOpen(false);
      setOpenSubItemKey(null);
      setOpenMenuKey((prev) => {
        if (prev === action.key) {
          return null;
        }
        setActionMenuPos(computeClampedMenuPosition(rect, 156, 120));
        return action.key;
      });
    },
    [],
  );

  const closeAllMenus = useCallback(() => {
    setOpenSubItemKey(null);
    setSubMenuPos(null);
    setOpenMenuKey(null);
    setMoreOpen(false);
  }, []);

  const handleOpenSubmenu = useCallback((item: FloatingPillMenuItem, trigger: HTMLButtonElement) => {
    const hasSub = Boolean((item.subItems && item.subItems.length > 0) || item.customSubContent);
    if (!hasSub) {
      setOpenSubItemKey(null);
      setSubMenuPos(null);
      return;
    }
    subTriggerRef.current = trigger;
    const approxW = item.customSubContent ? 196 : 156;
    const approxH = item.customSubContent ? 260 : 120;
    setSubMenuPos(computeClampedSubmenuPosition(trigger.getBoundingClientRect(), approxW, approxH));
    setOpenSubItemKey(item.key);
  }, []);

  if (!visible) return null;
  if (!children && list.length === 0) return null;

  const segments = buildFloatingPillSegments(visibleActions, overflowActions.length > 0);

  const openMore = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setOpenMenuKey(null);
    setMenuPos(computeClampedMenuPosition(rect, 156, 120));
    setMoreOpen((open) => !open);
  };

  const clampedLeft = clampShiftX
    ? clampShiftX > 0
      ? `calc(50% + ${clampShiftX}px)`
      : `calc(50% - ${Math.abs(clampShiftX)}px)`
    : undefined;

  return (
    <div
      ref={rootRef}
      className={`wf-floating-top-pill nodrag nowheel nopan ${className}`.trim()}
      data-pill-clamp-shift={clampShift ? Math.round(clampShift * 100) / 100 : undefined}
      data-pill-clamp-shift-x={clampShiftX ? Math.round(clampShiftX * 100) / 100 : undefined}
      style={{
        top: -(topOffset * inverseScale) + clampShift,
        ...(clampedLeft ? { left: clampedLeft } : null),
        transform: `translate(-50%, -100%) scale(${inverseScale})`,
        transformOrigin: 'bottom center',
        ...style,
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
    >
      {children ? (
        children
      ) : (
        <>
          <div
            ref={measureRef}
            className="wf-floating-top-pill__measure"
            aria-hidden="true"
          >
            <div className="wf-floating-top-pill__group">
              {list.map((action) => (
                <MeasurePillButton key={action.key} action={action} />
              ))}
              <span className="wf-floating-top-pill__divider" data-pill-measure-divider="" />
              <button type="button" className="wf-floating-top-pill__btn" tabIndex={-1} data-pill-measure-key="__more__">
                {renderIcon(Ellipsis)}
                <span>{t('pill.more')}</span>
              </button>
            </div>
          </div>

          <div className="wf-floating-top-pill__group">
            {segments.map((segment, index) => (
              <React.Fragment key={segment.items[0]?.key ?? '__more__'}>
                {index > 0 && (
                  <span
                    className="wf-floating-top-pill__divider"
                    role="separator"
                    aria-orientation="vertical"
                  />
                )}
                <div className="wf-floating-top-pill__section">
                  {segment.items.map((action) => (
                    <PillButton
                      key={action.key}
                      action={action}
                      isOpen={openMenuKey === action.key}
                      onTriggerMenu={handleToggleActionMenu}
                      buttonRef={(el) => {
                        if (el) actionBtnRefs.current.set(action.key, el);
                        else actionBtnRefs.current.delete(action.key);
                      }}
                    />
                  ))}
                  {segment.appendMore && (
                    <button
                      ref={moreBtnRef}
                      type="button"
                      className={`wf-floating-top-pill__btn${moreOpen ? ' wf-floating-top-pill__btn--open' : ''}`}
                      title={t('pill.more')}
                      aria-haspopup="menu"
                      aria-expanded={moreOpen}
                      onClick={openMore}
                    >
                      {renderIcon(Ellipsis)}
                      <span>{t('pill.more')}</span>
                    </button>
                  )}
                </div>
              </React.Fragment>
            ))}
          </div>
        </>
      )}

      {openAction && actionMenuPos && openMenuItems.length > 0
        ? createPortal(
            <div
              ref={actionMenuRef}
              data-pill-action-menu={openAction.key}
              className="wf-floating-top-pill__more-menu wf-floating-top-pill__action-menu nodrag nopan"
              role="menu"
              style={{
                top: actionMenuPos.top,
                left: actionMenuPos.left,
                transformOrigin: actionMenuPos.transformOrigin,
              }}
              onKeyDown={handleMenuKeyDown}
              onMouseDown={stopToolbarNativeEvent}
              onPointerDown={stopToolbarNativeEvent}
              onClick={(e) => e.stopPropagation()}
            >
              {openMenuItems.map((item) => {
                const hasSub = Boolean((item.subItems && item.subItems.length > 0) || item.customSubContent);
                const isSubOpen = hasSub && openSubItemKey === item.key;
                return (
                  <React.Fragment key={item.key}>
                    {item.dividerBefore ? <span className="wf-floating-top-pill__more-divider" role="separator" /> : null}
                    <button
                      type="button"
                      role="menuitem"
                      className={`wf-floating-top-pill__more-item${hasSub ? ' wf-floating-top-pill__more-item--has-sub' : ''}`}
                      disabled={item.disabled}
                      title={item.title}
                      aria-haspopup={hasSub ? 'menu' : undefined}
                      aria-expanded={hasSub ? isSubOpen : undefined}
                      onMouseEnter={hasSub ? (event) => handleOpenSubmenu(item, event.currentTarget) : () => setOpenSubItemKey(null)}
                      onFocus={hasSub ? (event) => handleOpenSubmenu(item, event.currentTarget) : undefined}
                      onKeyDown={hasSub ? (event) => {
                        if (event.key === 'ArrowRight') {
                          event.preventDefault();
                          event.stopPropagation();
                          handleOpenSubmenu(item, event.currentTarget);
                          if (subFocusRafRef.current !== null) cancelAnimationFrame(subFocusRafRef.current);
                          subFocusRafRef.current = requestAnimationFrame(() => {
                            subFocusRafRef.current = null;
                            const firstSub = subMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
                            firstSub?.focus();
                          });
                        }
                      } : undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (hasSub) {
                          if (isSubOpen) {
                            setOpenSubItemKey(null);
                          } else {
                            handleOpenSubmenu(item, event.currentTarget);
                          }
                          return;
                        }
                        setOpenSubItemKey(null);
                        setOpenMenuKey(null);
                        item.onClick?.(event);
                      }}
                    >
                      <span className="wf-floating-top-pill__more-item-main">
                        {renderIcon(item.icon)}
                        <span>{item.label}</span>
                      </span>
                      {hasSub ? <ChevronRight size={13} className="wf-floating-top-pill__more-sub-arrow" aria-hidden="true" /> : null}
                    </button>
                  </React.Fragment>
                );
              })}
              {openAction.menuCustomContent ?? null}
            </div>,
            portalContainer ?? document.body,
          )
        : null}

      {hasValidSubMenu && activeSubItem && subMenuPos
        ? createPortal(
            <div
              ref={subMenuRef}
              data-pill-action-submenu={activeSubItem.key}
              data-pill-submenu={activeSubItem.key}
              className="wf-floating-top-pill__more-menu wf-floating-top-pill__sub-menu wf-floating-top-pill__submenu nodrag nopan"
              role="menu"
              style={{
                top: subMenuPos.top,
                left: subMenuPos.left,
                transformOrigin: subMenuPos.transformOrigin,
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') {
                  event.preventDefault();
                  event.stopPropagation();
                  setOpenSubItemKey(null);
                  subTriggerRef.current?.focus();
                  return;
                }
                handleMenuKeyDown(event);
              }}
              onMouseDown={stopToolbarNativeEvent}
              onPointerDown={stopToolbarNativeEvent}
              onClick={(e) => e.stopPropagation()}
            >
              {activeSubItem.customSubContent
                ? (typeof activeSubItem.customSubContent === 'function'
                    ? activeSubItem.customSubContent({ closeMenus: closeAllMenus })
                    : activeSubItem.customSubContent)
                : activeSubItems.map((sub) => (
                    <React.Fragment key={sub.key}>
                      {sub.dividerBefore ? <span className="wf-floating-top-pill__more-divider" role="separator" /> : null}
                      <button
                        type="button"
                        role="menuitem"
                        className="wf-floating-top-pill__more-item"
                        disabled={sub.disabled}
                        title={sub.title}
                        onClick={(event) => {
                          event.stopPropagation();
                          setOpenSubItemKey(null);
                          setOpenMenuKey(null);
                          setMoreOpen(false);
                          sub.onClick?.(event);
                        }}
                      >
                        <span className="wf-floating-top-pill__more-item-main">
                          {renderIcon(sub.icon)}
                          <span>{sub.label}</span>
                        </span>
                      </button>
                    </React.Fragment>
                  ))}
            </div>,
            portalContainer ?? document.body,
          )
        : null}

      {moreOpen && menuPos && overflowActions.length > 0
        ? createPortal(
            <div
              ref={moreMenuRef}
              data-pill-more-menu="true"
              className="wf-floating-top-pill__more-menu nodrag nopan"
              role="menu"
              style={{
                top: menuPos.top,
                left: menuPos.left,
                transformOrigin: menuPos.transformOrigin,
              }}
              onKeyDown={handleMenuKeyDown}
              onMouseDown={stopToolbarNativeEvent}
              onPointerDown={stopToolbarNativeEvent}
              onClick={(e) => e.stopPropagation()}
            >
              {overflowActions.map((action, index) => {
                const menuLabel = action.label || action.title;
                if (Array.isArray(action.menuItems) && action.menuItems.length > 0) {
                  const nextAction = overflowActions[index + 1];
                  const nextIsGroup = Boolean(nextAction && Array.isArray(nextAction.menuItems) && nextAction.menuItems.length > 0);
                  return (
                    <React.Fragment key={action.key}>
                      {index > 0 ? <span className="wf-floating-top-pill__more-divider" role="separator" /> : null}
                      {menuLabel ? (
                        <div className="wf-floating-top-pill__more-group-label" role="presentation">
                          {menuLabel}
                        </div>
                      ) : null}
                      {action.menuItems.map((item) => {
                        const hasSub = Boolean((item.subItems && item.subItems.length > 0) || item.customSubContent);
                        const isSubOpen = hasSub && openSubItemKey === item.key;
                        return (
                          <React.Fragment key={item.key}>
                            {item.dividerBefore ? <span className="wf-floating-top-pill__more-divider" role="separator" /> : null}
                            <button
                              type="button"
                              role="menuitem"
                              className={`wf-floating-top-pill__more-item${hasSub ? ' wf-floating-top-pill__more-item--has-sub' : ''}`}
                              disabled={action.disabled || item.disabled}
                              title={item.title}
                              aria-haspopup={hasSub ? 'menu' : undefined}
                              aria-expanded={hasSub ? isSubOpen : undefined}
                              onMouseEnter={hasSub && !action.disabled && !item.disabled ? (event) => handleOpenSubmenu(item, event.currentTarget) : () => setOpenSubItemKey(null)}
                              onKeyDown={hasSub ? (event) => {
                                if (event.key === 'ArrowRight') {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  handleOpenSubmenu(item, event.currentTarget);
                                  if (subFocusRafRef.current !== null) cancelAnimationFrame(subFocusRafRef.current);
                                  subFocusRafRef.current = requestAnimationFrame(() => {
                                    subFocusRafRef.current = null;
                                    const firstSub = subMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
                                    firstSub?.focus();
                                  });
                                }
                              } : undefined}
                              onClick={(event) => {
                                event.stopPropagation();
                                if (hasSub) {
                                  if (isSubOpen) {
                                    setOpenSubItemKey(null);
                                  } else {
                                    handleOpenSubmenu(item, event.currentTarget);
                                  }
                                  return;
                                }
                                setOpenSubItemKey(null);
                                setMoreOpen(false);
                                item.onClick?.(event);
                              }}
                            >
                              <span className="wf-floating-top-pill__more-item-main">
                                {renderIcon(item.icon)}
                                <span>{item.label}</span>
                              </span>
                              {hasSub ? <ChevronRight size={13} className="wf-floating-top-pill__more-sub-arrow" aria-hidden="true" /> : null}
                            </button>
                          </React.Fragment>
                        );
                      })}
                      {action.menuCustomContent ?? null}
                      {nextAction && !nextIsGroup ? <span className="wf-floating-top-pill__more-divider" role="separator" /> : null}
                    </React.Fragment>
                  );
                }
                return (
                  <button
                    key={action.key}
                    type="button"
                    role="menuitem"
                    className="wf-floating-top-pill__more-item"
                    disabled={action.disabled}
                    title={action.title}
                    onClick={(event) => {
                      action.onClick?.(event);
                      setMoreOpen(false);
                    }}
                  >
                    {renderIcon(action.icon)}
                    {menuLabel ? <span>{menuLabel}</span> : null}
                  </button>
                );
              })}
            </div>,
            portalContainer ?? document.body,
          )
        : null}
    </div>
  );
};

export default memo(FloatingTopPill);
