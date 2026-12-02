import { useEffect, useMemo, useRef, useState } from 'react'
import { ActionRow, Button, ConfirmModal, Divider, PageHeader } from 'dsh-ui-kit'
import { AccountCard } from './AccountCard.jsx'
import { AccountInspectorDrawer } from './AccountInspectorDrawer.jsx'
import { AccountTable } from './AccountTable.jsx'
import { ConnectModal } from './ConnectModal.jsx'
import { EmptyState } from './EmptyState.jsx'
import { FilterBar } from './FilterBar.jsx'
import { OverviewBar } from './OverviewBar.jsx'
import { SeatSummaryBar } from './SeatSummaryBar.jsx'
import { PlusIcon } from './icons.jsx'
import { useAccounts } from './use-accounts.js'
import { injectAccountsStyles } from './styles.js'
import { disconnectAccount, patchAccount } from './api.js'
import { accountKey, filterAccounts, fmt, localeText, presentStatuses, sortAccounts, summarize, uniqueValues } from './view.js'

const SKELETON_CARDS = 8
const VIEW_STORAGE_KEY = 'omnimux-accounts-view'

/**
 * @returns {'grid' | 'table'}
 */
function readStoredView() {
  try {
    const value = window.localStorage.getItem(VIEW_STORAGE_KEY)
    return value === 'table' ? 'table' : 'grid'
  } catch {
    return 'grid'
  }
}

/**
 * Unified Accounts page body: seat summary bar + overview strip + filter
 * toolbar + card grid or table, inspector drawer, connect dialog, bulk bar,
 * loading skeleton, need-login gate, partial-provider alert and empty state.
 *
 * `active` is first-level page visibility. The overlay stays mounted while
 * hidden so the list does not flash a skeleton on the next open; floating
 * dialogs/drawers and transient notices are dropped on hide.
 * @param {{ t: (key: string) => string, active?: boolean, showHeader?: boolean, onClose?: () => void }} props
 */
export function AccountsSection({ t, active = true, showHeader = false, onClose }) {
  useEffect(() => {
    injectAccountsStyles()
  }, [])

  const {
    phase,
    accounts,
    seats,
    providerErrors,
    error,
    busy,
    renewingId,
    refresh,
    watchConnect,
    verifyConnect,
    patch,
    disconnect,
    renewSeat,
  } = useAccounts()

  const [filters, setFilters] = useState({ query: '', platform: '', group: '', status: '', statusGroup: '', overview: '' })
  const [sortKey, setSortKey] = useState('display_name')
  const [sortDir, setSortDir] = useState('asc')
  const [view, setView] = useState(readStoredView)
  const [modalOpen, setModalOpen] = useState(false)
  const [connectPlatform, setConnectPlatform] = useState('')
  const [connectAccountId, setConnectAccountId] = useState('')
  const [connectProvider, setConnectProvider] = useState('')
  const [inspectedKey, setInspectedKey] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [bulkProgress, setBulkProgress] = useState(null) // null | { done, total }
  const [confirmTarget, setConfirmTarget] = useState(null) // null | { kind: 'single', id: string, name: string, provider?: string } | { kind: 'bulk' }
  const [sectionError, setSectionError] = useState('') // bulk failures; hook errors ride `error`
  const wasActive = useRef(active)
  const disconnectConfirmLockRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, view)
    } catch {
      // storage unavailable — the toggle still works for this session
    }
  }, [view])

  // Hidden overlay: drop floating UI so it does not come back on the next open.
  useEffect(() => {
    const returning = active && !wasActive.current
    wasActive.current = active
    if (!active) {
      setModalOpen(false)
      setConnectPlatform('')
      setConnectAccountId('')
      setConnectProvider('')
      setInspectedKey('')
      setConfirmTarget(null)
      return undefined
    }
    if (returning) void refresh()
    return undefined
  }, [active, refresh])

  // Drop selection & inspector entries whose accounts disappeared (disconnect / refresh).
  useEffect(() => {
    setSelected((current) => {
      const alive = new Set(accounts.map((row) => accountKey(row)))
      const next = new Set([...current].filter((rowKey) => alive.has(rowKey)))
      return next.size === current.size ? current : next
    })
    setInspectedKey((current) => (current && accounts.some((row) => accountKey(row) === current) ? current : ''))
  }, [accounts])

  const inspectedAccount = useMemo(
    () => (inspectedKey ? accounts.find((row) => accountKey(row) === inspectedKey) || null : null),
    [accounts, inspectedKey],
  )
  const summary = useMemo(() => summarize(accounts), [accounts])
  const platforms = useMemo(() => uniqueValues(accounts, 'platform'), [accounts])
  const groups = useMemo(() => uniqueValues(accounts, 'group'), [accounts])
  const statuses = useMemo(() => presentStatuses(accounts), [accounts])
  const visible = useMemo(
    () => sortAccounts(filterAccounts(accounts, filters), sortKey, sortDir),
    [accounts, filters, sortKey, sortDir],
  )

  const bulkRunning = bulkProgress !== null
  const combinedBusy = bulkRunning || busy !== '' ? (bulkRunning ? 'bulk' : busy) : ''

  /**
   * Overview stat click → filter patch. `null` clears every filter.
   * @param {{ status?: string, statusGroup?: string, platform?: string, overview?: string } | null} filter
   */
  const onFilterClick = (filter) => {
    if (filter === null) {
      setFilters({ query: '', platform: '', group: '', status: '', statusGroup: '', overview: '' })
      return
    }
    setFilters((current) => {
      if (filter.statusGroup !== undefined) {
        const nextGroup = current.statusGroup === filter.statusGroup ? '' : filter.statusGroup
        return { ...current, status: '', statusGroup: nextGroup, overview: '' }
      }
      if (filter.overview !== undefined) {
        const nextOverview = current.overview === filter.overview ? '' : filter.overview
        return { ...current, platform: '', overview: nextOverview }
      }
      return { ...current, ...filter }
    })
  }

  /** Table header click: same key flips direction, new key resets to asc. */
  const onSortHeader = (key) => {
    if (key === sortKey) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'))
      return
    }
    setSortKey(key)
    setSortDir('asc')
  }

  const openConnect = (targetPlatform = '', targetAccountId = '', targetProvider = '') => {
    setConnectPlatform(typeof targetPlatform === 'string' ? targetPlatform : '')
    setConnectAccountId(typeof targetAccountId === 'string' ? targetAccountId : '')
    setConnectProvider(typeof targetProvider === 'string' ? targetProvider : '')
    setModalOpen(true)
  }

  const closeConnect = () => {
    setModalOpen(false)
    setConnectPlatform('')
    setConnectAccountId('')
    setConnectProvider('')
    void refresh()
  }

  /**
   * @param {Record<string, unknown> | null} _row new account row (unused copy)
   */
  const handleConnected = (_row) => {
    setModalOpen(false)
    setConnectPlatform('')
    setConnectAccountId('')
    setConnectProvider('')
    setSectionError('')
    void refresh()
  }

  const toggleSelect = (rowKey) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(rowKey)) next.delete(rowKey)
      else next.add(rowKey)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelected((current) => {
      const keys = visible.map((row) => accountKey(row))
      const all = keys.length > 0 && keys.every((rowKey) => current.has(rowKey))
      const next = new Set(current)
      if (all) keys.forEach((rowKey) => next.delete(rowKey))
      else keys.forEach((rowKey) => next.add(rowKey))
      return next
    })
  }

  /**
   * Serial bulk runner (no concurrency to avoid OAuth-side rate limits).
   * @param {(row: { id: string, provider?: string }) => Promise<{ ok: boolean, status: number }>} work
   */
  const runBulk = async (work) => {
    const keys = [...selected]
    if (keys.length === 0 || bulkProgress !== null) return
    /** @type {string[]} */
    const failures = []
    let signedOut = false
    let done = 0
    setSectionError('')
    setBulkProgress({ done: 0, total: keys.length })
    for (const rowKey of keys) {
      if (signedOut) break
      const target = accounts.find((row) => accountKey(row) === rowKey)
      const id = target ? String(target.id) : rowKey
      const provider = target && typeof target.provider === 'string' && target.provider ? target.provider : undefined
      try {
        const result = await work({ id, provider })
        if (result.status === 401) {
          signedOut = true
        } else if (!result.ok) {
          failures.push(rowKey)
        }
      } catch {
        failures.push(rowKey)
      }
      done += 1
      if (mountedRef.current) setBulkProgress({ done, total: keys.length })
    }
    if (!mountedRef.current) return
    setBulkProgress(null)
    setSelected(new Set())
    setConfirmTarget(null)
    await refresh()
    if (!mountedRef.current) return
    if (!signedOut && failures.length > 0) {
      setSectionError(fmt(t('bulk.partialError'), { count: failures.length }))
    }
  }

  const bulkDisconnect = () => {
    return runBulk(({ id, provider }) => disconnectAccount(id, { provider }))
  }

  /**
   * @param {boolean} value
   */
  const bulkAgent = (value) => {
    return runBulk(({ id, provider }) => patchAccount(id, { agent_usable: value }, { provider }))
  }

  if (phase === 'loading') {
    return (
      <div className="omnimux-accounts-root" role="status" aria-label={t('loading')}>
        <div className="omnimux-accounts-skeleton" aria-hidden="true">
          {Array.from({ length: SKELETON_CARDS }, (_, index) => (
            <div key={index} className="omnimux-accounts-skeleton-card" />
          ))}
        </div>
      </div>
    )
  }

  if (phase === 'need-login') {
    const signIn = () => {
      const gate = typeof window !== 'undefined' ? /** @type {any} */ (window).__omnimuxAuth : undefined
      if (gate && typeof gate.ensureLogin === 'function') {
        gate.ensureLogin({
          kind: 'explicit',
          action: 'accounts',
          reason: t('needLogin'),
          onSuccess: () => { void refresh() },
        })
      } else {
        void refresh()
      }
    }
    return (
      <div className="omnimux-accounts-root">
        <p className="omnimux-accounts-muted">{t('needLogin')}</p>
        <p className="omnimux-accounts-muted">{t('needLoginHint')}</p>
        <Button variant="primary" onClick={signIn}>
          {t('login')}
        </Button>
      </div>
    )
  }

  const errorText = sectionError !== '' ? sectionError : error
  const partialProviderText = providerErrors.length > 0
    ? fmt(t('provider.partialError'), {
      providers: providerErrors.map((entry) => localeText(t, `provider.${entry.provider}`, entry.provider)).join(', '),
    })
    : ''

  return (
    <div className="omnimux-accounts-root">
      {showHeader && (
        <PageHeader
          title={t('title')}
        />
      )}
      <div className="omnimux-accounts-action-row">
        <ActionRow
          primaryAction={
            <Button
              variant="primary"
              leadingIcon={<PlusIcon />}
              disabled={combinedBusy !== ''}
              onClick={() => { openConnect() }}
            >
              {t('connect')}
            </Button>
          }
        />
      </div>
      <SeatSummaryBar t={t} seats={seats} />
      <OverviewBar t={t} summary={summary} filters={filters} onFilterClick={onFilterClick} busy={combinedBusy} />
      <Divider />

      {/* 吸附栈：筛选工具行 + 批量条，随整页滚动到顶后固定（骨架契约 §二·补，Issue 1977） */}
      <div className="omx-stage-sticky">
      {accounts.length > 0 ? (
        <div className="omnimux-accounts-toolbar">
          <FilterBar
            t={t}
            query={filters.query}
            platform={filters.platform}
            group={filters.group}
            status={filters.status}
            sortKey={sortKey}
            sortDir={sortDir}
            view={view}
            platforms={platforms}
            groups={groups}
            statuses={statuses}
            onFilterChange={(patchFilters) => {
              setFilters((current) => ({
                ...current,
                ...patchFilters,
                ...(patchFilters.status !== undefined ? { statusGroup: '', overview: '' } : {}),
                ...(patchFilters.platform !== undefined ? { overview: '' } : {}),
              }))
            }}
            onSortChange={(patchSort) => {
              if (patchSort.key !== undefined) setSortKey(patchSort.key)
              if (patchSort.dir !== undefined) setSortDir(patchSort.dir)
            }}
            onViewChange={setView}
            busy={combinedBusy}
          />
        </div>
      ) : null}
      {selected.size > 0 ? (
        <div className="omnimux-accounts-bulkbar">
          <span className="omnimux-accounts-bulk-text">
            {fmt(t('bulk.selected'), { count: selected.size })}
          </span>
          {bulkProgress !== null ? (
            <span className="omnimux-accounts-bulk-progress">
              {String(bulkProgress.done)}/{String(bulkProgress.total)}
            </span>
          ) : null}
          <Button
            variant="danger"
            size="sm"
            disabled={combinedBusy !== ''}
            onClick={() => { setConfirmTarget({ kind: 'bulk' }) }}
          >
            {t('bulk.disconnect')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={combinedBusy !== ''}
            onClick={() => { void bulkAgent(true) }}
          >
            {t('bulk.agentOn')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={combinedBusy !== ''}
            onClick={() => { void bulkAgent(false) }}
          >
            {t('bulk.agentOff')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={combinedBusy !== ''}
            onClick={() => { setSelected(new Set()) }}
          >
            {t('bulk.clear')}
          </Button>
        </div>
      ) : null}
      {partialProviderText !== '' ? (
        <p className="omnimux-accounts-provider-warn" role="status">{partialProviderText}</p>
      ) : null}
      {errorText !== '' ? <p className="omnimux-accounts-error" role="alert">{errorText}</p> : null}
      </div>

      {accounts.length === 0 ? (
        <EmptyState t={t} onConnect={() => { openConnect() }} busy={combinedBusy} />
      ) : visible.length === 0 ? (
        <div className="omnimux-accounts-filter-empty">
          <p className="omnimux-accounts-muted">{t('filter.noResults')}</p>
          <Button variant="outline" size="sm" onClick={() => { onFilterClick(null) }}>
            {t('action.resetFilters')}
          </Button>
        </div>
      ) : view === 'table' ? (
        <AccountTable
          t={t}
          accounts={visible}
          selected={selected}
          sortKey={sortKey}
          sortDir={sortDir}
          busy={combinedBusy}
          onSortHeader={onSortHeader}
          onToggleSelect={toggleSelect}
          onToggleSelectAll={toggleSelectAll}
          onInspect={(row) => { setInspectedKey(accountKey(row)) }}
          onReauthorize={(targetPlatform, targetAccountId, targetProv) => { openConnect(targetPlatform, targetAccountId, targetProv) }}
          onAgentToggle={(id, next, prov) => { void patch(id, { agent_usable: next }, { provider: prov }) }}
          onDisconnect={(id, name, prov) => { setConfirmTarget({ kind: 'single', id, name, provider: prov }) }}
        />
      ) : (
        <div className="omnimux-accounts-grid">
          {visible.map((account) => {
            const rowKey = accountKey(account)
            return (
              <AccountCard
                key={rowKey}
                t={t}
                account={account}
                selected={selected.has(rowKey)}
                busy={combinedBusy}
                onToggleSelect={toggleSelect}
                onInspect={(row) => { setInspectedKey(accountKey(row)) }}
                onReauthorize={(targetPlatform, targetAccountId, targetProv) => { openConnect(targetPlatform, targetAccountId, targetProv) }}
                onAgentToggle={(id, next, prov) => { void patch(id, { agent_usable: next }, { provider: prov }) }}
                onDisconnect={(id, name, prov) => { setConfirmTarget({ kind: 'single', id, name, provider: prov }) }}
              />
            )
          })}
        </div>
      )}
      <AccountInspectorDrawer
        t={t}
        account={inspectedAccount}
        seats={seats}
        busy={combinedBusy}
        renewingId={renewingId}
        onClose={() => { setInspectedKey('') }}
        onPatch={patch}
        onRenewSeat={renewSeat}
        onReauthorize={(targetPlatform, targetAccountId, targetProv) => {
          setInspectedKey('')
          openConnect(targetPlatform, targetAccountId, targetProv)
        }}
        onDisconnect={(id, name, prov) => {
          setInspectedKey('')
          setConfirmTarget({ kind: 'single', id, name, provider: prov })
        }}
      />
      <ConfirmModal
        open={confirmTarget !== null}
        onClose={() => { if (combinedBusy === '' && !disconnectConfirmLockRef.current) setConfirmTarget(null) }}
        title={confirmTarget?.kind === 'single' ? t('disconnect.singleTitle') : t('disconnect.bulkTitle')}
        message={
          confirmTarget?.kind === 'single'
            ? fmt(t('card.confirmDisconnect'), { name: confirmTarget.name })
            : fmt(t('bulk.confirmDisconnect'), { count: selected.size })
        }
        confirmLabel={t('disconnect')}
        cancelLabel={t('action.cancel')}
        confirmVariant="danger"
        confirmLoading={combinedBusy !== ''}
        onConfirm={() => {
          if (disconnectConfirmLockRef.current) return
          disconnectConfirmLockRef.current = true
          const release = () => {
            disconnectConfirmLockRef.current = false
            if (mountedRef.current) setConfirmTarget(null)
          }
          if (confirmTarget?.kind === 'single') {
            void disconnect(confirmTarget.id, { provider: confirmTarget.provider }).finally(release)
          } else if (confirmTarget?.kind === 'bulk') {
            void bulkDisconnect().finally(release)
          } else {
            disconnectConfirmLockRef.current = false
          }
        }}
      />
      {modalOpen ? (
        <ConnectModal
          t={t}
          accounts={accounts}
          initialPlatform={connectPlatform}
          targetAccountId={connectAccountId}
          targetProvider={connectProvider}
          watchConnect={watchConnect}
          verifyConnect={verifyConnect}
          onClose={closeConnect}
          onConnected={handleConnected}
        />
      ) : null}
    </div>
  )
}
