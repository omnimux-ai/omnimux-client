/**
 * 账号监控左栏：单选分组导航（#3451）。
 *
 * The old multi-select filter is gone. The column now behaves like a grouped
 * navigation: 「全部」is the default target, accounts are grouped by platform,
 * and clicking a row switches the timeline to that single account. Each row
 * reveals a「更多」menu on hover with account actions (delete).
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, ConfirmModal, IconButton } from 'dsh-ui-kit'
import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { formatCount, rivalLocaleOf } from './rival-format.js'
import { selectedAccountIds, toAccountFilterRow } from './rival-filter.js'
import { AccountFilterRow } from './RivalAccountFilter.jsx'
import { browserOnlyPlatform } from './rival-health.js'
import { openExternalUrl } from './open-url.js'
import {
  areAllPlatformsCollapsed,
  readCollapsedPlatforms,
  toggleAllPlatformsCollapsed,
  togglePlatformCollapsed,
  writeCollapsedPlatforms,
} from './rival-collapse.js'

const PLATFORM_ORDER = ['x', 'tiktok', 'youtube', 'instagram']
const platformLabel = (platform, t) => (platform === 'x' ? 'X' : t(`platform.${platform}`))

/**
 * @param {{
 *   t: (key: string) => string,
 *   accounts: Array<Record<string, any>>,
 *   selection: { mode: 'all' | 'subset', ids: string[] | Set<string> },
 *   allIds?: string[],
 *   onSelect: (id: string) => void,
 *   onReset: () => void,
 *   onRemove?: (id: string) => Promise<{ ok: boolean, message?: string }>,
 *   onRefresh?: (id: string) => void,
 *   onRetry?: (id: string) => void,
 *   quotaLeft?: number,
 *   refreshBusy?: boolean,
 *   active?: boolean,
 * }} props
 */
export function RivalAccountColumn(props) {
  const {
    t, accounts, selection, allIds, onSelect, onReset, onRemove, onRefresh, onRetry, onPluginRefresh,
    quotaLeft, supportedPlatforms, refreshBusy = false, active = true,
  } = props
  const list = Array.isArray(accounts) ? accounts : []
  const ids = Array.isArray(allIds) ? allIds : list.map((account) => String(account?.id ?? ''))
  const rows = list.map((account) => toAccountFilterRow(account, { mode: 'subset', ids: [] }))
  const selected = selectedAccountIds(ids, selection)
  const selectedId = selection.mode === 'subset' && selected.length === 1 ? selected[0] : null
  const locale = rivalLocaleOf(t)
  const [menu, setMenu] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [collapsedPlatforms, setCollapsedPlatforms] = useState(() => readCollapsedPlatforms())
  const collapsedRef = useRef(collapsedPlatforms)
  collapsedRef.current = collapsedPlatforms
  const asideRef = useRef(null)

  // Sticky offset/max-height follow the real Stage scrollport (#3448).
  useLayoutEffect(() => {
    const node = asideRef.current
    if (!node) return undefined
    const scroll = node.closest('.omx-stage-scroll')
    if (!scroll) return undefined
    let header = scroll.querySelector('.omx-stage-sticky')
    let observer = null
    const read = () => {
      header = scroll.querySelector('.omx-stage-sticky')
      const headerHeight = header ? header.getBoundingClientRect().height : 0
      const scrollHeight = scroll.clientHeight
      if (headerHeight <= 0 || scrollHeight <= 0) return
      node.style.setProperty('--omnimux-rival-sticky-h', `${headerHeight}px`)
      node.style.setProperty('--omnimux-rival-scroll-h', `${scrollHeight}px`)
    }
    read()
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(read)
      observer.observe(scroll)
      if (header) observer.observe(header)
    }
    window.addEventListener('resize', read)
    return () => {
      window.removeEventListener('resize', read)
      if (observer) observer.disconnect()
    }
  }, [active])

  useEffect(() => {
    if (!menu) return undefined
    const close = (event) => {
      if (event?.target?.closest?.('.omnimux-rival-menu')) return
      setMenu(null)
    }
    const onKey = (event) => { if (event.key === 'Escape') setMenu(null) }
    const onViewport = () => setMenu(null)
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onViewport, true)
    window.addEventListener('resize', onViewport)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onViewport, true)
      window.removeEventListener('resize', onViewport)
    }
  }, [menu])

  /**
   * Whether the open menu belongs to a platform the cloud cannot collect. Read
   * from the same source the Host refuses on, so the menu cannot offer a refresh
   * the API answers with 409 — and it stays right after a capture clears
   * `error_code`.
   */
  const menuBrowserOnly = browserOnlyPlatform(
    list.find((entry) => String(entry?.id) === String(menu?.id))?.platform,
    supportedPlatforms,
  )

  const openMore = (event, id) => {
    const rect = event.currentTarget.getBoundingClientRect()
    setMenu({
      id,
      left: Math.max(8, Math.min(rect.right - 176, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 184)),
      top: Math.min(rect.bottom + 4, (typeof window !== 'undefined' ? window.innerHeight : 768) - 96),
    })
  }

  const askRemove = (id) => {
    const account = list.find((entry) => String(entry?.id) === String(id))
    const handle = String(account?.handle || '')
    const nickname = String(account?.nickname || '')
    const name = nickname && handle ? `${nickname}（${handle}）` : (nickname || handle || id)
    setMenu(null)
    setConfirm({ id, name, busy: false, error: '' })
  }

  const remove = async () => {
    if (!confirm || confirm.busy) return
    const id = confirm.id
    setConfirm({ ...confirm, busy: true, error: '' })
    let result
    try {
      result = await onRemove?.(id)
    } catch {
      result = { ok: false }
    }
    if (result && result.ok === false) {
      setConfirm((previous) => (previous ? { ...previous, busy: false, error: result.message || t('rivalAccounts.column.removeFailed') } : previous))
      return
    }
    setConfirm(null)
  }

  const groups = []
  for (const account of list) {
    const platform = String(account?.platform || '')
    const group = groups.find((entry) => entry.platform === platform)
    if (group) group.accounts.push(account)
    else groups.push({ platform, accounts: [account] })
  }
  groups.sort((a, b) => {
    const ai = PLATFORM_ORDER.indexOf(a.platform)
    const bi = PLATFORM_ORDER.indexOf(b.platform)
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
  })
  const groupKeys = groups.map((group) => group.platform || 'unknown')
  const allCollapsed = areAllPlatformsCollapsed(collapsedPlatforms, groupKeys)
  const allCollapsedLabel = t(allCollapsed ? 'rivalAccounts.column.expandAll' : 'rivalAccounts.column.collapseAll')

  const togglePlatform = (groupKey) => {
    const next = togglePlatformCollapsed(collapsedRef.current, groupKey)
    collapsedRef.current = next
    setCollapsedPlatforms(next)
    writeCollapsedPlatforms(next)
    setMenu(null)
  }

  const toggleAllPlatforms = () => {
    const next = toggleAllPlatformsCollapsed(collapsedRef.current, groupKeys)
    collapsedRef.current = next
    setCollapsedPlatforms(next)
    writeCollapsedPlatforms(next)
    setMenu(null)
  }

  return (
    <aside ref={asideRef} className="omnimux-rival-accounts" aria-label={t('rivalAccounts.column.title')}>
      <header className="omnimux-rival-accounts-head">
        <span className="omnimux-rival-accounts-title">{t('rivalAccounts.column.title')}</span>
        {groups.length > 0 ? (
          <IconButton
            variant="ghost"
            size="xs"
            className="omnimux-rival-accounts-collapse-all"
            data-collapsed-all={allCollapsed ? 'true' : 'false'}
            aria-label={allCollapsedLabel}
            title={allCollapsedLabel}
            onClick={toggleAllPlatforms}
          >
            {allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
          </IconButton>
        ) : null}
      </header>
      <div className="omnimux-rival-accounts-list" role="navigation" aria-label={t('rivalAccounts.column.title')}>
        <div
          className={`omnimux-rival-accounts-all${selection.mode === 'all' ? ' is-selected' : ''}`}
          role="button"
          tabIndex={0}
          aria-current={selection.mode === 'all' ? 'page' : undefined}
          onClick={onReset}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onReset()
            }
          }}
        >
          <span className="omnimux-rival-accounts-all-label">{t('rivalAccounts.column.all')}</span>
          <span className="omnimux-rival-accounts-all-count">{formatCount(list.length, locale)}</span>
        </div>
        {groups.map((group) => {
          const groupKey = group.platform || 'unknown'
          const label = platformLabel(group.platform, t)
          const collapsed = collapsedPlatforms.has(groupKey)
          const hasSelected = selectedId !== null && group.accounts.some((account) => String(account.id) === selectedId)
          const panelId = `omnimux-rival-group-items-${groupKey}`
          const toggleLabel = String(
            t(collapsed ? 'rivalAccounts.column.expandPlatform' : 'rivalAccounts.column.collapsePlatform'),
          ).replace('{platform}', label)
          return (
            <section
              className={`omnimux-rival-account-group${collapsed ? ' is-collapsed' : ''}`}
              key={groupKey}
              data-platform={groupKey}
              data-collapsed={collapsed ? 'true' : 'false'}
              aria-label={label}
            >
              <h3 className="omnimux-rival-account-group-heading">
                <Button
                  variant="ghost"
                  size="xs"
                  shape="default"
                  staticScale
                  className={`omnimux-rival-account-group-toggle${collapsed && hasSelected ? ' has-selected' : ''}`}
                  aria-expanded={!collapsed}
                  aria-controls={collapsed ? undefined : panelId}
                  aria-label={toggleLabel}
                  title={toggleLabel}
                  onClick={() => togglePlatform(groupKey)}
                >
                  <span className={`omnimux-rival-account-group-chevron${collapsed ? ' is-collapsed' : ''}`} aria-hidden="true">
                    <ChevronDown size={13} strokeWidth={2} />
                  </span>
                  <span className="omnimux-rival-account-group-title">{label}</span>
                  <span className="omnimux-rival-account-group-count">{formatCount(group.accounts.length, locale)}</span>
                </Button>
              </h3>
              {collapsed ? null : (
                <div className="omnimux-rival-account-group-items" id={panelId}>
                  {group.accounts.map((account) => {
                    const row = rows.find((entry) => entry.id === String(account.id))
                    if (!row) return null
                    return (
                      <AccountFilterRow
                        key={row.id}
                        row={row}
                        t={t}
                        selected={selectedId === row.id}
                        onSelect={onSelect}
                        onMore={openMore}
                        menuOpen={menu?.id === row.id}
                        onRetry={onRetry}
                        onPluginRefresh={onPluginRefresh}
                        quotaLeft={quotaLeft}
                        supportedPlatforms={supportedPlatforms}
                        refreshBusy={refreshBusy}
                        onOpenProfile={(url) => openExternalUrl(url)}
                      />
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>
      {menu ? (
        <div
          className="omnimux-rival-menu"
          role="menu"
          aria-label={t('rivalAccounts.column.more')}
          style={{ left: `${menu.left}px`, top: `${menu.top}px` }}
        >
          {/* 云端没有采集能力的平台（如小红书）：「刷新」只会换来一次 409 和一句
              「请用浏览器更新」，所以菜单里只留那个唯一有效的动作。 */}
          {menuBrowserOnly ? null : (
            <Button
              variant="ghost"
              size="sm"
              className="omnimux-rival-menu-item"
              role="menuitem"
              autoFocus={!(refreshBusy || quotaLeft === 0)}
              title={refreshBusy || quotaLeft === 0 ? t('rivalAccounts.column.refreshBlocked') : undefined}
              disabled={refreshBusy || quotaLeft === 0}
              onClick={() => {
                onRefresh?.(menu.id)
                setMenu(null)
              }}
            >
              {t('rivalAccounts.column.refresh')}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="omnimux-rival-menu-item"
            role="menuitem"
            autoFocus={menuBrowserOnly || refreshBusy || quotaLeft === 0}
            onClick={() => {
              onPluginRefresh?.(menu.id)
              setMenu(null)
            }}
          >
            {t('rivalAccounts.column.pluginRefresh')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="omnimux-rival-menu-item is-danger"
            role="menuitem"
            onClick={() => askRemove(menu.id)}
          >
            {t('rivalAccounts.column.remove')}
          </Button>
        </div>
      ) : null}
      <ConfirmModal
        open={Boolean(confirm)}
        title={t('rivalAccounts.column.removeTitle')}
        message={confirm?.error
          ? <span role="alert">{confirm.error}</span>
          : String(t('rivalAccounts.column.removeMessage')).replace('{name}', confirm?.name || '')}
        confirmLabel={t('rivalAccounts.column.removeConfirm')}
        cancelLabel={t('rivalAccounts.column.removeCancel')}
        confirmVariant="danger"
        confirmLoading={confirm?.busy === true}
        onConfirm={remove}
        onClose={() => { if (!confirm?.busy) setConfirm(null) }}
      />
    </aside>
  )
}
