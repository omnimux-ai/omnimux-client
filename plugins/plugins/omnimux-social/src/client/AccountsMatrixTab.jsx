import { useEffect, useMemo, useState } from 'react'
import {
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  SearchField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { AccountCard } from './AccountCard.jsx'
import { AccountInspectorDrawer } from './AccountInspectorDrawer.jsx'
import { AccountTable } from './AccountTable.jsx'
import { AddAccountModal } from './AddAccountModal.jsx'
import { GridViewIcon, ShieldIcon, TableViewIcon } from './icons.jsx'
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
  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await runAccountAction(target, async () => {
      await api.deleteAccount(target.id, true)
      if (selectedId === target.id) setSelectedId(null)
    })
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
        <div className="omnimux-social-card-grid">
          {filteredAccounts.map((acc) => (
            <AccountCard
              key={acc.id}
              account={acc}
              t={t}
              busyId={busyId}
              onSelect={(row) => setSelectedId(row.id)}
              onToggleAgent={handleToggleAgent}
              onLaunchBrowser={handleLaunchBrowser}
              onStopBrowser={handleStopBrowser}
              onProbeLogin={handleProbeLogin}
              onRelogin={handleRelogin}
              onDetectFingerprint={handleDetectFingerprint}
              onRandomizeFingerprint={handleRandomizeFingerprint}
              onToggleArchive={handleToggleArchive}
              onRequestDelete={setDeleteTarget}
            />
          ))}
        </div>
      ) : (
        <AccountTable
          accounts={filteredAccounts}
          t={t}
          busyId={busyId}
          onSelect={(row) => setSelectedId(row.id)}
          onToggleAgent={handleToggleAgent}
          onLaunchBrowser={handleLaunchBrowser}
        />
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
    </>
  )
}
