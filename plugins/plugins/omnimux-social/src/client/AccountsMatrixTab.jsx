import { useEffect, useMemo, useRef, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconChevronDownOutline14,
  IconRefreshOutline16,
  SearchField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { AccountCard, SelectionCheckbox } from './AccountCard.jsx'
import { AccountInspectorDrawer } from './AccountInspectorDrawer.jsx'
import { AccountTable } from './AccountTable.jsx'
import { AddAccountModal } from './AddAccountModal.jsx'
import { ArchiveIcon, GridViewIcon, ShieldIcon, TableViewIcon } from './icons.jsx'
import { SOCIAL_PLATFORMS } from './platforms.js'

export function AccountsMatrixTab({
  overview,
  accounts,
  groups,
  profiles,
  proxies,
  t,
  notify,
  reloadAll,
}) {
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [groupFilter, setGroupFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [viewMode, setViewMode] = useState('cards')
  const [selectedId, setSelectedId] = useState(null)
  const [addOpen, setAddOpen] = useState(false)
  const [submittingAdd, setSubmittingAdd] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [auditing, setAuditing] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [reloginRequest, setReloginRequest] = useState(null)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [batchPendingAction, setBatchPendingAction] = useState(null)
  const batchBusy = Boolean(batchPendingAction)
  const [batchMoreOpen, setBatchMoreOpen] = useState(false)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [networkResults, setNetworkResults] = useState({})
  const lastCheckedIdRef = useRef(null)
  const batchMoreRef = useRef(null)

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter((acc) => {
      if (platformFilter !== 'all' && acc.platform !== platformFilter) return false
      if (groupFilter !== 'all' && acc.group !== groupFilter) return false
      if (statusFilter !== 'all' && acc.status !== statusFilter) return false
      if (q) {
        const hay = `${acc.handle} ${acc.displayName || ''} ${acc.group || ''} ${acc.platform}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [accounts, platformFilter, groupFilter, statusFilter, search])

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedId) || null,
    [accounts, selectedId],
  )

  const stats = overview?.accountStats || {}
  const riskAlerts = Number(stats.highRiskAccounts || 0) + Number(stats.warnAccounts || 0)
  const totalAccounts = stats.accountsTotal ?? accounts.length
  const loggedInCount = stats.loggedInAccounts ?? 0
  const agentUsableCount = stats.agentUsableAccounts ?? 0

  const platformOptions = [
    { value: 'all', label: t('filterAll') },
    ...SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label })),
  ]
  const groupOptions = [
    { value: 'all', label: t('filterAll') },
    ...groups.map((g) => ({ value: g, label: g })),
  ]
  const statusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'active', label: t('statusActive') },
    { value: 'paused', label: t('statusPaused') },
    { value: 'archived', label: t('statusArchived') },
  ]
  const hasCustomGroups = groups.some((g) => g && g !== 'default') || groups.length > 1

  useEffect(() => {
    if (groupFilter !== 'all' && (!hasCustomGroups || !groups.includes(groupFilter))) {
      setGroupFilter('all')
    }
  }, [groupFilter, hasCustomGroups, groups])

  useEffect(() => {
    const visibleSet = new Set(filteredAccounts.map((a) => a.id))
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Set()
      for (const id of prev) {
        if (visibleSet.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : prev
    })
    if (lastCheckedIdRef.current && !visibleSet.has(lastCheckedIdRef.current)) {
      lastCheckedIdRef.current = null
    }
  }, [filteredAccounts])

  const visibleSelectedAccounts = useMemo(
    () => filteredAccounts.filter((a) => selectedIds.has(a.id)),
    [filteredAccounts, selectedIds],
  )
  const allVisibleSelected =
    filteredAccounts.length > 0 && visibleSelectedAccounts.length === filteredAccounts.length
  const someVisibleSelected =
    visibleSelectedAccounts.length > 0 && visibleSelectedAccounts.length < filteredAccounts.length
  const anySelectedBound = visibleSelectedAccounts.some((a) => Boolean(a.profileId))
  const anySelectedRunning = visibleSelectedAccounts.some((a) => Boolean(a.profileRunning && a.profileId))
  const anySelectedActive = visibleSelectedAccounts.some((a) => a.status !== 'archived')
  const anySelectedArchived = visibleSelectedAccounts.some((a) => a.status === 'archived')

  useEffect(() => {
    if (visibleSelectedAccounts.length === 0) {
      setBatchMoreOpen(false)
      setBatchDeleteOpen(false)
      return undefined
    }
    if (addOpen || selectedId || deleteTarget || batchDeleteOpen || batchMoreOpen) {
      return undefined
    }
    const onKeyDown = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      const activeEl = document.activeElement
      if (
        activeEl instanceof HTMLElement &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return
      }
      setSelectedIds(new Set())
      lastCheckedIdRef.current = null
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [visibleSelectedAccounts.length, addOpen, selectedId, deleteTarget, batchDeleteOpen, batchMoreOpen])

  const handleToggleSelect = (account, shiftKey) => {
    const id = account.id
    const anchorId = lastCheckedIdRef.current
    const curIdx = filteredAccounts.findIndex((a) => a.id === id)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (shiftKey && anchorId) {
        const anchorIdx = filteredAccounts.findIndex((a) => a.id === anchorId)
        if (anchorIdx !== -1 && curIdx !== -1) {
          const lo = Math.min(anchorIdx, curIdx)
          const hi = Math.max(anchorIdx, curIdx)
          for (let i = lo; i <= hi; i += 1) {
            next.add(filteredAccounts[i].id)
          }
          return next
        }
      }
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    lastCheckedIdRef.current = id
  }

  const handleToggleSelectAll = () => {
    if (batchBusy) return
    setSelectedIds((prev) => {
      const visibleIds = filteredAccounts.map((a) => a.id)
      const allSel = visibleIds.length > 0 && visibleIds.every((id) => prev.has(id))
      return allSel ? new Set() : new Set(visibleIds)
    })
    lastCheckedIdRef.current = null
  }

  const handleClearSelection = () => {
    setSelectedIds(new Set())
    setBatchMoreOpen(false)
    lastCheckedIdRef.current = null
  }

  const handleToggleAgent = async (account, nextValue) => {
    setBusyId(account.id)
    try {
      await api.setAgentUsable(account.id, nextValue)
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleLaunchBrowser = async (account) => {
    setBusyId(account.id)
    try {
      await api.launchAccountBrowser(account.id)
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const runAccountAction = async (account, fn) => {
    setBusyId(account.id)
    try {
      await fn()
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleStopBrowser = (account) => runAccountAction(account, () => api.stopAccountBrowser(account.id))
  const handleProbeLogin = (account) => runAccountAction(account, () => api.probeAccountLogin(account.id))
  const handleRelogin = (account) => {
    setSelectedId(account.id)
    setReloginRequest({ accountId: account.id, nonce: Date.now() })
  }
  const handleDetectFingerprint = (account) =>
    runAccountAction(account, () => api.manageProfiles({ action: 'detect_suite', profileId: account.profileId }))
  const handleRandomizeFingerprint = (account) =>
    runAccountAction(account, () => api.manageProfiles({ action: 'rerandomize', profileId: account.profileId }))
  const handleToggleArchive = (account) =>
    runAccountAction(account, () =>
      api.updateAccount(account.id, { status: account.status === 'archived' ? 'active' : 'archived' }),
    )
  const handleCheckNetwork = async (account) => {
    setBusyId(account.id)
    try {
      const res = await api.checkAccountNetwork(account.id)
      const resolvedProxyId = res.proxyId ?? account.resolvedProxyId ?? account.proxyId ?? null
      setNetworkResults((prev) => ({
        ...prev,
        [account.id]: {
          proxyId: resolvedProxyId,
          status: res.status || (res.ok ? 'ok' : 'failed'),
          ok: Boolean(res.ok),
          latencyMs: res.latencyMs ?? null,
          exitIp: res.exitIp || null,
          error: res.error || null,
        },
      }))
      if (res.status === 'skipped') {
        notify(t('batchNetworkDirectOnly'), false)
      } else if (!res.ok) {
        notify(res.error || t('networkFailed'), true)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : t('networkFailed')
      setNetworkResults((prev) => ({
        ...prev,
        [account.id]: {
          proxyId: account.resolvedProxyId ?? account.proxyId ?? null,
          status: 'failed',
          ok: false,
          latencyMs: null,
          exitIp: null,
          error: message,
        },
      }))
      notify(message, true)
    } finally {
      setBusyId(null)
    }
  }

  const runBatchAction = async (batchAction, extra = {}) => {
    const ids = visibleSelectedAccounts.map((a) => a.id)
    if (ids.length === 0) return
    setBatchPendingAction(batchAction)
    setBatchMoreOpen(false)
    try {
      const res = await api.batchAccounts({ batchAction, accountIds: ids, ...extra })
      if (batchAction === 'check_network' && Array.isArray(res?.results)) {
        const accountMap = new Map(accounts.map((a) => [a.id, a]))
        setNetworkResults((prev) => {
          const next = { ...prev }
          for (const row of res.results) {
            if (!row?.accountId) continue
            const matchedAcc = accountMap.get(row.accountId)
            const resolvedProxyId = row.proxyId ?? matchedAcc?.resolvedProxyId ?? matchedAcc?.proxyId ?? null
            next[row.accountId] = {
              proxyId: resolvedProxyId,
              status: row.status || (row.ok ? 'ok' : 'failed'),
              ok: Boolean(row.ok),
              latencyMs: row.latencyMs ?? null,
              exitIp: row.exitIp || null,
              error: row.error || null,
            }
          }
          return next
        })
        if (Number(res.failed || 0) > 0) {
          notify(
            t('batchPartialFailure')
              .replace('{ok}', String(res.succeeded || 0))
              .replace('{fail}', String(res.failed || 0)),
            true,
          )
        } else if (Number(res.succeeded || 0) === 0 && Number(res.skipped || 0) > 0) {
          notify(t('batchNetworkDirectOnly'), true)
        }
        return
      }

      if (batchAction === 'delete') {
        const deletedIds = new Set(
          (res?.results || []).filter((r) => r?.status === 'ok').map((r) => r.accountId),
        )
        setSelectedIds((prev) => {
          const next = new Set(prev)
          for (const id of deletedIds) next.delete(id)
          return next
        })
        if (deletedIds.size > 0) {
          setNetworkResults((prev) => {
            const next = { ...prev }
            for (const id of deletedIds) delete next[id]
            return next
          })
        }
        if (selectedId && deletedIds.has(selectedId)) {
          setSelectedId(null)
        }
      }

      await reloadAll({ silent: true })
      if (Number(res?.failed || 0) > 0) {
        notify(
          t('batchPartialFailure')
            .replace('{ok}', String(res.succeeded || 0))
            .replace('{fail}', String(res.failed || 0)),
          true,
        )
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBatchPendingAction(null)
    }
  }

  const batchMoreItems = useMemo(() => {
    const items = [
      {
        id: 'probe_login',
        label: t('probeLogin'),
        icon: <IconRefreshOutline16 size={14} />,
        disabled: batchBusy || !anySelectedBound,
      },
      {
        id: 'check_consistency',
        label: t('batchConsistency'),
        icon: <ShieldIcon size={14} />,
        disabled: batchBusy,
      },
    ]
    if (anySelectedActive || anySelectedArchived) {
      items.push({ type: 'separator', id: 'sep_batch_lifecycle' })
      if (anySelectedActive) {
        items.push({
          id: 'archive',
          label: t('menuArchiveAccount'),
          icon: <ArchiveIcon size={14} />,
          disabled: batchBusy,
        })
      }
      if (anySelectedArchived) {
        items.push({
          id: 'restore',
          label: t('menuRestoreAccount'),
          icon: <ArchiveIcon size={14} />,
          disabled: batchBusy,
        })
      }
    }
    return items
  }, [t, batchBusy, anySelectedBound, anySelectedActive, anySelectedArchived])

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await runAccountAction(target, async () => {
      await api.deleteAccount(target.id, true)
      if (selectedId === target.id) setSelectedId(null)
    })
  }
  const handleConfirmBatchDelete = async () => {
    setBatchDeleteOpen(false)
    await runBatchAction('delete', { confirm: true })
  }

  const handleCreateAccount = async (payload) => {
    setSubmittingAdd(true)
    try {
      await api.createAccount(payload)
      setAddOpen(false)
      await reloadAll()
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setSubmittingAdd(false)
    }
  }

  const handleAuditMatrix = async () => {
    setAuditing(true)
    try {
      await api.checkMatrixConsistency()
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setAuditing(false)
    }
  }

  return (
    <>
      <div className="omnimux-social-summary-strip" aria-label={t('tabAccounts')}>
        <span className="omnimux-social-summary-item">
          <span>{t('kpiTotal')}</span>
          <strong>{totalAccounts}</strong>
        </span>
        <span className="omnimux-social-summary-item">
          <span>{t('kpiLoggedIn')}</span>
          <strong>{loggedInCount}</strong>
        </span>
        <span className="omnimux-social-summary-item">
          <span>{t('kpiAgentUsable')}</span>
          <strong>{agentUsableCount}</strong>
        </span>
        {riskAlerts > 0 && (
          <span className="omnimux-social-summary-item" data-tone="warn">
            <span>{t('kpiRiskWarn')}</span>
            <strong>{riskAlerts}</strong>
          </span>
        )}
      </div>

      <FilterBar
        className="omnimux-social-filterbar"
        search={
          <SearchField
            value={search}
            placeholder={t('searchPlaceholder')}
            onValueChange={setSearch}
          />
        }
        filters={
          <>
            <DropdownSelect
              value={platformFilter}
              options={platformOptions}
              onChange={setPlatformFilter}
              aria-label={t('colPlatform')}
            />
            {hasCustomGroups && (
              <DropdownSelect
                value={groupFilter}
                options={groupOptions}
                onChange={setGroupFilter}
                aria-label={t('colGroup')}
              />
            )}
            <DropdownSelect
              value={statusFilter}
              options={statusOptions}
              onChange={setStatusFilter}
              aria-label={t('colStatus')}
            />
          </>
        }
        actions={
          <div className="omnimux-social-row">
            <Button
              variant="ghost"
              size="sm"
              loading={auditing}
              onClick={handleAuditMatrix}
            >
              <ShieldIcon size={14} />
              <span>{t('checkAllConsistency')}</span>
            </Button>
            <div className="omnimux-social-seg-group" role="group" aria-label={t('colActions')}>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn"
                data-active={viewMode === 'cards' ? 'true' : 'false'}
                onClick={() => setViewMode('cards')}
              >
                <GridViewIcon size={13} />
                <span>{t('viewCards')}</span>
              </Button>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn"
                data-active={viewMode === 'table' ? 'true' : 'false'}
                onClick={() => setViewMode('table')}
              >
                <TableViewIcon size={13} />
                <span>{t('viewTable')}</span>
              </Button>
            </div>
            <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
              {t('addAccount')}
            </Button>
          </div>
        }
      />

      {filteredAccounts.length === 0 ? (
        <EmptyState
          title={t('emptyAccountsTitle')}
          description={t('emptyAccountsDesc')}
          action={
            <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
              {t('addAccount')}
            </Button>
          }
        />
      ) : viewMode === 'cards' ? (
        <div
          className="omnimux-social-card-grid"
          data-selecting={visibleSelectedAccounts.length > 0 ? 'true' : undefined}
        >
          {filteredAccounts.map((acc) => (
            <AccountCard
              key={acc.id}
              account={acc}
              t={t}
              busyId={busyId}
              selected={selectedIds.has(acc.id)}
              networkResult={networkResults[acc.id] || null}
              onSelect={(row) => setSelectedId(row.id)}
              onToggleSelect={handleToggleSelect}
              onLaunchBrowser={handleLaunchBrowser}
              onStopBrowser={handleStopBrowser}
              onProbeLogin={handleProbeLogin}
              onRelogin={handleRelogin}
              onCheckNetwork={handleCheckNetwork}
              onDetectFingerprint={handleDetectFingerprint}
              onRandomizeFingerprint={handleRandomizeFingerprint}
              onToggleArchive={handleToggleArchive}
              onRequestDelete={setDeleteTarget}
            />
          ))}
        </div>
      ) : (
        <div
          className="omnimux-social-table-wrap"
          data-selecting={visibleSelectedAccounts.length > 0 ? 'true' : undefined}
        >
          <AccountTable
            accounts={filteredAccounts}
            t={t}
            busyId={busyId}
            selectedIds={selectedIds}
            allSelected={allVisibleSelected}
            someSelected={someVisibleSelected}
            onSelect={(row) => setSelectedId(row.id)}
            onToggleSelect={handleToggleSelect}
            onToggleSelectAll={handleToggleSelectAll}
            onToggleAgent={handleToggleAgent}
            onLaunchBrowser={handleLaunchBrowser}
          />
        </div>
      )}

      <AddAccountModal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onSubmit={handleCreateAccount}
        onLoggedIn={() => {
          setAddOpen(false)
          void reloadAll({ silent: true })
        }}
        onNotify={notify}
        profiles={profiles}
        proxies={proxies}
        t={t}
        submitting={submittingAdd}
      />

      <AccountInspectorDrawer
        account={selectedAccount}
        profiles={profiles}
        proxies={proxies}
        t={t}
        reloginRequest={reloginRequest}
        onReloginHandled={() => setReloginRequest(null)}
        onClose={() => setSelectedId(null)}
        onNotify={notify}
        onChanged={() => reloadAll({ silent: true })}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `${t('confirmDeleteAccountTitle')} ${deleteTarget.handle}` : t('confirmDeleteAccountTitle')}
        message={t('confirmDeleteAccountDesc')}
        confirmVariant="danger"
        confirmLabel={t('deleteAccount')}
        cancelLabel={t('cancel')}
        confirmLoading={Boolean(deleteTarget && busyId === deleteTarget.id)}
        onConfirm={() => {
          void handleConfirmDelete()
        }}
      />

      {visibleSelectedAccounts.length > 0 && (
        <div
          className="omnimux-social-batch-bar"
          role="region"
          data-batch-bar="true"
          aria-label={t('selectedCount').replace('{n}', String(visibleSelectedAccounts.length))}
        >
          <SelectionCheckbox
            checked={allVisibleSelected ? true : 'mixed'}
            label={t('selectAllAccounts')}
            dataProps={{ 'data-account-select-all': 'bar' }}
            onToggle={handleToggleSelectAll}
          />
          <span className="omnimux-social-batch-count">
            {t('selectedCount').replace('{n}', String(visibleSelectedAccounts.length))}
          </span>
          <Button variant="ghost" size="xs" disabled={batchBusy} onClick={handleClearSelection}>
            {t('clearSelection')}
          </Button>
          <span className="omnimux-social-batch-divider" aria-hidden="true" />
          <Button
            variant="secondary"
            size="xs"
            disabled={batchBusy || !anySelectedBound}
            loading={batchPendingAction === 'launch_browser'}
            data-batch-action="launch_browser"
            onClick={() => void runBatchAction('launch_browser')}
          >
            {t('openBrowser')}
          </Button>
          {anySelectedRunning && (
            <Button
              variant="secondary"
              size="xs"
              disabled={batchBusy}
              loading={batchPendingAction === 'stop_browser'}
              data-batch-action="stop_browser"
              onClick={() => void runBatchAction('stop_browser')}
            >
              {t('stopBrowser')}
            </Button>
          )}
          <Button
            variant="secondary"
            size="xs"
            disabled={batchBusy}
            loading={batchPendingAction === 'check_network'}
            data-batch-action="check_network"
            onClick={() => void runBatchAction('check_network')}
          >
            {t('checkNetwork')}
          </Button>
          <Menu
            open={batchMoreOpen && !batchBusy}
            portal
            dense
            side="top"
            align="end"
            anchorRef={batchMoreRef}
            returnFocus={() => batchMoreRef.current}
            items={batchMoreItems}
            onSelect={(id) => void runBatchAction(id)}
            onClose={() => setBatchMoreOpen(false)}
            anchor={(
              <Button
                ref={batchMoreRef}
                variant="ghost"
                size="xs"
                disabled={batchBusy}
                aria-haspopup="menu"
                aria-expanded={batchMoreOpen && !batchBusy}
                data-batch-more="true"
                onClick={() => setBatchMoreOpen((prev) => !prev)}
              >
                <span>{t('batchMoreActions')}</span>
                <IconChevronDownOutline14 size={13} />
              </Button>
            )}
          />
          <Button
            variant="danger"
            size="xs"
            disabled={batchBusy}
            data-batch-action="delete"
            onClick={() => {
              setBatchMoreOpen(false)
              setBatchDeleteOpen(true)
            }}
          >
            {t('deleteAccount')}
          </Button>
        </div>
      )}

      <ConfirmModal
        open={batchDeleteOpen}
        onClose={() => setBatchDeleteOpen(false)}
        title={t('batchDeleteTitle')}
        message={t('batchDeleteDesc').replace('{n}', String(visibleSelectedAccounts.length))}
        confirmVariant="danger"
        confirmLabel={t('batchDeleteConfirm').replace('{n}', String(visibleSelectedAccounts.length))}
        cancelLabel={t('cancel')}
        confirmLoading={batchBusy}
        onConfirm={() => {
          void handleConfirmBatchDelete()
        }}
      />
    </>
  )
}
