/**
 * FloatingTopPill — 节点上方唯一胶囊操作栏。
 *
 * 声明式 actions：主区在左、次区在右；同构时主/次之间加竖分割线，
 * 混排文字按钮与纯图标按钮时在两者边界加竖分割线；超 maxWidth 时折进「更多」。
 * 空 actions / visible=false 不渲染。
 */

import React, { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ellipsis } from 'lucide-react';
import { useCanvasZoom } from '../hooks/useCanvasZoom';
import { useT } from '../../i18n';
import { inverseScaleForZoom } from '../utils/nodeVisualMath';
import {
  DEFAULT_PILL_MAX_WIDTH,
  buildFloatingPillSegments,
  hasVisiblePillLabel,
  partitionToolbarActions,
  type ToolbarSection,
} from '../utils/nodeToolbarLogic';
import { computePillClampShift } from '../utils/pillClamp';
import { useCanvasDismissLayer } from '../utils/canvasDismissLayer.ts';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';

export interface FloatingPillAction {
  key: string;
  /** 可见短文案；缺省时胶囊只渲染图标，读屏走 title / aria-label。 */
  label?: React.ReactNode;
  icon?: React.ComponentType<{ size?: number; className?: string }> | React.ReactNode;
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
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
}

function renderIcon(icon: FloatingPillAction['icon']) {
  if (!icon) return null;
  if (React.isValidElement(icon)) return icon;
  const IconComp = icon as React.ComponentType<{ size?: number; className?: string }>;
  return <IconComp size={13} className="wf-floating-top-pill__icon" />;
}

function actionClassName(action: Pick<FloatingPillAction, 'variant' | 'className'>): string {
  return [
    'wf-floating-top-pill__btn',
    action.variant === 'primary' ? 'wf-floating-top-pill__btn--primary' : '',
    action.variant === 'success' ? 'wf-floating-top-pill__btn--success' : '',
    action.className || '',
  ]
    .filter(Boolean)
    .join(' ');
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

const PillButton: React.FC<{
  action: FloatingPillAction;
  measureKey?: string;
}> = ({ action, measureKey }) => (
  <button
    type="button"
    className={actionClassName(action)}
    onClick={action.onClick}
    disabled={action.disabled}
    title={action.title}
    aria-label={action.title ? action.title : undefined}
    data-pill-measure-key={measureKey ?? action.key}
  >
    {renderIcon(action.icon)}
    {action.label ? <span>{action.label}</span> : null}
  </button>
);

export const FloatingTopPill: React.FC<FloatingTopPillProps> = ({
  actions,
  visible = true,
  maxWidth = DEFAULT_PILL_MAX_WIDTH,
  children,
  inverseScale: externalInverseScale,
  topOffset = 30,
  className = '',
  style,
}) => {
  const t = useT();
  const zoom = useCanvasZoom();
  const calculatedInverseScale = useMemo(() => inverseScaleForZoom(zoom), [zoom]);
  const inverseScale = externalInverseScale ?? calculatedInverseScale;

  const measureRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const clampShiftRef = useRef(0);
  const [clampShift, setClampShift] = useState(0);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [overflowKeys, setOverflowKeys] = useState<string[]>([]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);

  const list = actions ?? [];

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
      setMenuPos(null);
      return;
    }
    if (!moreOpen) {
      setMenuPos(null);
    }
  }, [visible, moreOpen]);

  useCanvasDismissLayer({
    open: Boolean(visible && moreOpen),
    containsTarget: (target) => {
      if (moreBtnRef.current?.contains(target)) return true;
      const menu = document.querySelector('[data-pill-more-menu="true"]');
      return Boolean(menu?.contains(target));
    },
    onDismiss: () => setMoreOpen(false),
    returnFocusRef: moreBtnRef,
  });

  // 视口上沿保护：胶囊不得被 .react-flow 的 overflow 裁掉（Issue #3604）。
  // 用「未加偏移的 top」反推，避免测量到已下移的位置后反复归零。
  useLayoutEffect(() => {
    if (!visible) return;
    const measure = () => {
      const el = rootRef.current;
      if (!el) return;
      const boundary = el.closest('.react-flow') as HTMLElement | null;
      if (!boundary) {
        clampShiftRef.current = 0;
        setClampShift((prev) => (prev === 0 ? prev : 0));
        return;
      }
      const pillTop = el.getBoundingClientRect().top;
      const unclampedTop = pillTop - clampShiftRef.current * zoom;
      const shift = computePillClampShift({
        pillTop: unclampedTop,
        boundaryTop: boundary.getBoundingClientRect().top,
        zoom,
      });
      clampShiftRef.current = shift;
      setClampShift((prev) => (Math.abs(prev - shift) < 0.5 ? prev : shift));
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    const boundary = rootRef.current?.closest('.react-flow') as HTMLElement | null;
    if (observer) {
      if (rootRef.current) observer.observe(rootRef.current);
      if (boundary) observer.observe(boundary);
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [visible, zoom, list, topOffset]);

  if (!visible) return null;
  if (!children && list.length === 0) return null;

  const overflowSet = new Set(overflowKeys);
  const visibleActions = list.filter((action) => !overflowSet.has(action.key));
  const overflowActions = list.filter((action) => overflowSet.has(action.key));
  const segments = buildFloatingPillSegments(visibleActions, overflowActions.length > 0);

  const openMore = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuPos({ top: rect.bottom + 6, left: rect.left });
    setMoreOpen((open) => !open);
  };

  return (
    <div
      ref={rootRef}
      className={`wf-floating-top-pill nodrag nowheel nopan ${className}`.trim()}
      data-pill-clamp-shift={clampShift ? Math.round(clampShift * 100) / 100 : undefined}
      style={{
        top: -(topOffset * inverseScale) + clampShift,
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
                <PillButton key={action.key} action={action} />
              ))}
              <span className="wf-floating-top-pill__divider" data-pill-measure-divider="" />
              <button type="button" className="wf-floating-top-pill__btn" data-pill-measure-key="__more__">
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
                    <PillButton key={action.key} action={action} />
                  ))}
                  {segment.appendMore && (
                    <button
                      ref={moreBtnRef}
                      type="button"
                      className="wf-floating-top-pill__btn"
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

      {moreOpen && menuPos && overflowActions.length > 0
        ? createPortal(
            <div
              data-pill-more-menu="true"
              className="wf-floating-top-pill__more-menu nodrag nopan"
              role="menu"
              style={{ top: menuPos.top, left: menuPos.left }}
              onMouseDown={stopToolbarNativeEvent}
              onPointerDown={stopToolbarNativeEvent}
              onClick={(e) => e.stopPropagation()}
            >
              {overflowActions.map((action) => {
                const menuLabel = action.label || action.title;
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
            document.body,
          )
        : null}
    </div>
  );
};

export default memo(FloatingTopPill);
