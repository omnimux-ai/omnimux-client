import { forwardRef } from 'react'
import type { HTMLAttributes, ReactNode } from 'react'
import {
  IconCloseOutline16,
  IconRefreshOutline16,
} from '../icons/compat-icons.tsx'
import { IconButton } from '../button/Button.tsx'
import { Tabs } from '../tabs/Tabs.tsx'
import type { PageHeaderTabItem } from '../tabs/Tabs.tsx'
import { cssClass } from '../internal/cssClass.ts'
import { cx } from '../internal/cx.ts'
import { resolveKitLocale } from '../internal/locale.ts'
import { L1_SURFACE_VALUE } from '../theme/materials.ts'
import css from './PageHeader.module.css'

export type { PageHeaderTabItem } from '../tabs/Tabs.tsx'

export type PageHeaderSurface = 'transparent' | 'glass'

export interface PageHeaderProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode
  subtitle?: ReactNode
  badge?: ReactNode
  tabs?: { items: PageHeaderTabItem[]; activeId: string; onChange: (id: string) => void }
  actions?: ReactNode
  onRefresh?: () => void | Promise<void>
  refreshing?: boolean
  refreshTitle?: string
  onClose?: () => void
  closeTitle?: string
  breadcrumb?: ReactNode
  surface?: PageHeaderSurface
}

const PAGE_HEADER_CLASS = cssClass(css.pageHeader, 'pageHeader')
const GLASS_CLASS = cssClass(css.glass, 'glass')
const HEADING_CLASS = cssClass(css.heading, 'heading')
const BREADCRUMB_CLASS = cssClass(css.breadcrumb, 'breadcrumb')
const TITLE_ROW_CLASS = cssClass(css.titleRow, 'titleRow')
const TITLE_CLASS = cssClass(css.title, 'title')
const SUBTITLE_CLASS = cssClass(css.subtitle, 'subtitle')
const TABS_CONTAINER_CLASS = cssClass(css.tabsContainer, 'tabsContainer')
const CONTROLS_CLASS = cssClass(css.controls, 'controls')
const REFRESH_SPIN_CLASS = cssClass(css.refreshSpin, 'refreshSpin')

/**
 * Standard Layer 1 Page Header for OmniMux first-level product stages.
 * Typography single source of truth: 20px / 600 / 28px.
 * Layout: heading (breadcrumb + title + subtitle) | tabs | controls (actions + refresh + close).
 */
export const PageHeader = forwardRef<HTMLElement, PageHeaderProps>(function PageHeader(
  {
    title,
    subtitle,
    badge,
    tabs,
    actions,
    onRefresh,
    refreshing = false,
    refreshTitle,
    onClose,
    closeTitle,
    breadcrumb,
    surface = 'transparent',
    className,
    ...rest
  },
  ref,
) {
  const isEn = resolveKitLocale() === 'en'
  const resolvedRefreshTitle = refreshTitle ?? (isEn ? 'Refresh' : '刷新')
  const resolvedCloseTitle = closeTitle ?? (isEn ? 'Close' : '关闭')
  const isGlass = surface === 'glass'

  return (
    <header
      {...rest}
      ref={ref}
      className={cx(PAGE_HEADER_CLASS, isGlass && GLASS_CLASS, className)}
      data-omnimux-surface={isGlass ? L1_SURFACE_VALUE : undefined}
    >
      <div className={HEADING_CLASS}>
        {breadcrumb && (
          <div className={BREADCRUMB_CLASS}>
            {breadcrumb}
          </div>
        )}
        <div className={TITLE_ROW_CLASS}>
          {typeof title === 'string' ? <h1 className={TITLE_CLASS}>{title}</h1> : title}
          {badge}
        </div>
        {subtitle && (typeof subtitle === 'string' ? <p className={SUBTITLE_CLASS}>{subtitle}</p> : subtitle)}
      </div>

      {tabs && (
        <div className={TABS_CONTAINER_CLASS}>
          <Tabs
            items={tabs.items}
            activeId={tabs.activeId}
            onChange={tabs.onChange}
            size="sm"
          />
        </div>
      )}

      <div className={CONTROLS_CLASS}>
        {actions}

        {onRefresh && (
          <IconButton
            variant="ghost"
            size="sm"
            aria-label={resolvedRefreshTitle}
            title={resolvedRefreshTitle}
            aria-busy={refreshing || undefined}
            className={refreshing ? REFRESH_SPIN_CLASS : undefined}
            disabled={refreshing}
            onClick={() => {
              if (!refreshing) void onRefresh()
            }}
          >
            <IconRefreshOutline16 />
          </IconButton>
        )}

        {onClose && (
          <IconButton
            variant="ghost"
            size="sm"
            aria-label={resolvedCloseTitle}
            title={resolvedCloseTitle}
            onClick={() => {
              onClose()
            }}
          >
            <IconCloseOutline16 />
          </IconButton>
        )}
      </div>
    </header>
  )
})
