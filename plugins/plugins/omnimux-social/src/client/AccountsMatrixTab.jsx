import { useEffect, useMemo, useRef, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconButton,
  IconChevronDownOutline14,
  IconEllipsisOutline16,
  IconRefreshOutline16,
  SearchField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { AccountCard, SelectionCheckbox } from './AccountCard.jsx'
import { AccountInspectorDrawer } from './AccountInspectorDrawer.jsx'
import { AccountTable } from './AccountTable.jsx'
import { AddAccountModal } from './AddAccountModal.jsx'
import { ArchiveIcon, GridViewIcon, ShieldIcon, TableViewIcon } from './icons.jsx'
import { buildPlatformSelectOptions, resolvePlatformInfo } from './platforms.js'

const PLATFORM_SEARCH_ALIASES = Object.freeze({
  tiktok: 'tiktok 抖音国际版',
  x: 'x twitter',
  youtube: 'youtube yt',
  instagram: 'instagram ins ig',
  facebook: 'facebook fb',
  douyin: 'douyin 抖音',
  xhs: 'xhs xiaohongshu rednote 小红书',
  kuaishou: 'kuaishou 快手',
  'wechat-channels': 'wechat channels shipinhao 微信视频号 视频号',
  bilibili: 'bilibili b站 哔哩哔哩',
})

export function AccountsMatrixTab({
  accounts,
  groups,
  proxies,
  devices = [],
  deviceToolchain = null,
  localMatrixEnabled = true,
  officialSignedIn = true,
  onOpenDeviceScreen,
  focusedAccountId = null,
  onClearFocusedAccount,
  pendingAddAccountDevice = null,
  onClearPendingAddAccountDevice,
  onNavigateDevice,
  overviewLoading = false,
  overviewError = null,
  pollError = null,
  stageVisible = true,
  t,
  notify,
  reloadAll,
}) {
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [groupFilter, setGroupFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [runtimeFilter, setRuntimeFilter] = useState('all')
  const [viewMode, setViewMode] = useState('cards')
  const [selectedId, setSelectedId] = useState(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addDefaults, setAddDefaults] = useState({ runtimeKind: 'browser', deviceId: '' })
  const [forceSwitchTarget, setForceSwitchTarget] = useState(null)

  useEffect(() => {
    if (!focusedAccountId) return
    if (accounts.some((a) => a.id === focusedAccountId)) {
      setSelectedId(focusedAccountId)
      onClearFocusedAccount?.()
    }
  }, [focusedAccountId, accounts, onClearFocusedAccount])

  useEffect(() => {
    if (!pendingAddAccountDevice) return
    setAddDefaults({ runtimeKind: 'device', deviceId: pendingAddAccountDevice })
    setAddOpen(true)
    onClearPendingAddAccountDevice?.()
  }, [pendingAddAccountDevice, onClearPendingAddAccountDevice])
  const [submittingAdd, setSubmittingAdd] = useState(false)
  const [busyCounts, setBusyCounts] = useState({})
  const [auditing, setAuditing] = useState(false)
  const auditInFlightRef = useRef(false)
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
  const headerMoreTriggerRef = useRef(null)
  const [headerMoreOpen, setHeaderMoreOpen] = useState(false)

  const busyIds = useMemo(
    () => new Set(Object.keys(busyCounts).filter((id) => busyCounts[id] > 0)),
    [busyCounts],
  )

  const addBusyId = (id) => {
    if (!id) return
    setBusyCounts((prev) => ({ ...prev, [id]: (prev[id] || 0) + 1 }))
  }

  const removeBusyId = (id) => {
    if (!id) return
    setBusyCounts((prev) => {
      const nextCount = (prev[id] || 1) - 1
      if (nextCount > 0) return { ...prev, [id]: nextCount }
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  useEffect(() => {
    if (stageVisible === false) {
      setAddOpen(false)
      setForceSwitchTarget(null)
      setSelectedId(null)
      setDeleteTarget(null)
      setBatchDeleteOpen(false)
      setBatchMoreOpen(false)
      setHeaderMoreOpen(false)
    }
  }, [stageVisible])

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter((acc) => {
      const rawGroup = acc.group ?? acc.groupName ?? 'default'
      if (platformFilter !== 'all' && acc.platform !== platformFilter) return false
      if (groupFilter !== 'all' && rawGroup !== groupFilter) return false
      if (statusFilter !== 'all' && acc.status !== statusFilter) return false
      if (runtimeFilter === 'official_api' && acc.runtimeKind !== 'official_api') return false
      if (runtimeFilter === 'device' && acc.runtimeKind !== 'device') return false
      if (runtimeFilter === 'browser' && acc.runtimeKind !== 'browser') return false
      if (q) {
        const platInfo = resolvePlatformInfo(acc.platform)
        const aliasText = PLATFORM_SEARCH_ALIASES[platInfo.id] || PLATFORM_SEARCH_ALIASES[acc.platform] || ''
        const groupText = rawGroup === 'default' ? `${rawGroup} ${t('envDefaultGroupName')}` : rawGroup
        const hay = `${acc.handle || ''} ${acc.displayName || ''} ${acc.deviceName || ''} ${groupText} ${acc.platform || ''} ${platInfo.label || ''} ${aliasText}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [accounts, platformFilter, groupFilter, statusFilter, runtimeFilter, search, t])

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedId) || null,
    [accounts, selectedId],
  )

  const platformOptions = useMemo(() => buildPlatformSelectOptions(t('filterAll')), [t])
  const groupOptions = [
    { value: 'all', label: t('filterAll') },
    ...groups.map((g) => ({ value: g, label: g === 'default' ? t('envDefaultGroupName') : g })),
  ]
  const statusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'active', label: t('statusActive') },
    { value: 'paused', label: t('statusPaused') },
    { value: 'archived', label: t('statusArchived') },
  ]
  const hasDeviceRuntime = localMatrixEnabled && (devices.length > 0 || accounts.some((a) => a.runtimeKind === 'device' || a.runtimeKind === 'official_api'))
  const runtimeOptions = [
    { value: 'all', label: t('deviceAccountFilterAll') },
    { value: 'official_api', label: t('officialDeviceFilter') },
    { value: 'browser', label: t('deviceAccountFilterBrowser') },
    { value: 'device', label: t('deviceAccountFilterDevice') },
  ]
  const hasCustomGroups = groups.some((g) => g && g !== 'default') || groups.length > 1

  useEffect(() => {
    if (groupFilter !== 'all' && (!hasCustomGroups || !groups.includes(groupFilter))) {
      setGroupFilter('all')
    }
  }, [groupFilter, hasCustomGroups, groups])

  useEffect(() => {
    if (runtimeFilter !== 'all' && !hasDeviceRuntime) {
      setRuntimeFilter('all')
    }
  }, [runtimeFilter, hasDeviceRuntime])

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
  const anySelectedBound = visibleSelectedAccounts.some((a) =>
    Boolean(a.profileId || (a.runtimeKind === 'device' && a.deviceId)),
  )
  const anySelectedRunning = visibleSelectedAccounts.some((a) =>
    Boolean((a.profileRunning && a.profileId) || (a.runtimeKind === 'device' && a.deviceId && a.deviceLeaseAccountId === a.id)),
  )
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

  const handleResetFilters = () => {
    setSearch('')
    setPlatformFilter('all')
    setGroupFilter('all')
    setStatusFilter('all')
    setRuntimeFilter('all')
  }

  const runAccountAction = async (account, fn) => {
    addBusyId(account.id)
    try {
      await fn()
      await reloadAll({ silent: true })
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
    } finally {
      removeBusyId(account.id)
    }
  }

  const handleToggleAgent = (account, nextValue) =>
    runAccountAction(account, () => api.setAgentUsable(account.id, nextValue))
  const handleLaunchBrowser = async (account, { forceSwitch = false } = {}) => {
    addBusyId(account.id)
    try {
      const res = await api.launchAccountBrowser(account.id, forceSwitch ? { forceSwitch: true } : {})
      await reloadAll({ silent: true })
      if (res?.runtimeKind === 'device') {
        const resolvedDevice =
          res.device ||
          devices.find((d) => d.id === account.deviceId) ||
          { id: account.deviceId, name: account.deviceName, transport: account.deviceTransport }
        onOpenDeviceScreen?.({ device: resolvedDevice, account })
      }
      return true
    } catch (err) {
      if (err?.code === 'device-busy' && err?.details?.canForceSwitch && !forceSwitch) {
        setForceSwitchTarget({ account, details: err.details })
        return false
      }
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
    } finally {
      removeBusyId(account.id)
    }
  }
  const handleStopBrowser = (account) => runAccountAction(account, () => api.stopAccountBrowser(account.id))
  const handleProbeLogin = (account) => runAccountAction(account, () => api.probeAccountLogin(account.id))
  const handleRelogin = async (account) => {
    if (account?.runtimeKind === 'official_api') {
      addBusyId(account.id)
      try {
        const res = await api.startOfficialConnect({ platform: 'tiktok' })
        if (res?.authUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
          window.open(res.authUrl, '_blank', 'noopener,noreferrer')
        }
        notify(t('officialConnectingHint'), false)
      } catch (err) {
        notify(err instanceof Error ? err.message : t('errorOperation'), true)
      } finally {
        removeBusyId(account.id)
      }
      return
    }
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
    addBusyId(account.id)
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
      removeBusyId(account.id)
    }
  }

  const runBatchAction = async (batchAction, extra = {}) => {
    const ids = visibleSelectedAccounts.map((a) => a.id)
    if (ids.length === 0) return false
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
        return true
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
      } else if (
        batchAction === 'delete' &&
        (res?.results || []).some((r) => ['failed', 'trashed_only'].includes(r?.profileCleanup?.status))
      ) {
        notify(t('deleteProfileCleanupWarn'), true)
      }
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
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
    if (!deleteTarget || busyIds.has(deleteTarget.id)) return
    const target = deleteTarget
    const ok = await runAccountAction(target, async () => {
      const res = await api.deleteAccount(target.id, true)
      if (selectedId === target.id) setSelectedId(null)
      if (['failed', 'trashed_only'].includes(res?.profileCleanup?.status)) {
        notify(t('deleteProfileCleanupWarn'), true)
      }
    })
    if (ok) setDeleteTarget(null)
  }

  const handleConfirmBatchDelete = async () => {
    if (batchBusy) return
    const ok = await runBatchAction('delete', { confirm: true })
    if (ok) setBatchDeleteOpen(false)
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
    if (auditInFlightRef.current) return
    auditInFlightRef.current = true
    setAuditing(true)
    try {
      await api.checkMatrixConsistency()
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      auditInFlightRef.current = false
      setAuditing(false)
    }
  }

  return (
    <>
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
              prefix={t('filterPrefixPlatform')}
              value={platformFilter}
              options={platformOptions}
              onChange={setPlatformFilter}
              aria-label={t('colPlatform')}
            />
            {hasCustomGroups && (
              <DropdownSelect
                prefix={t('filterPrefixGroup')}
                value={groupFilter}
                options={groupOptions}
                onChange={setGroupFilter}
                aria-label={t('colGroup')}
              />
            )}
            <DropdownSelect
              prefix={t('filterPrefixStatus')}
              value={statusFilter}
              options={statusOptions}
              onChange={setStatusFilter}
              aria-label={t('colStatus')}
            />
            {hasDeviceRuntime && (
              <DropdownSelect
                prefix={t('fieldRuntimeEnv')}
                value={runtimeFilter}
                options={runtimeOptions}
                onChange={setRuntimeFilter}
                aria-label={t('fieldRuntimeEnv')}
              />
            )}
          </>
        }
        actions={
          <div className="omnimux-social-row">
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
              {localMatrixEnabled ? t('addAccount') : t('officialConnectBtn')}
            </Button>
            {localMatrixEnabled && (
            <Menu
              open={Boolean(stageVisible && headerMoreOpen)}
              portal
              dense
              align="end"
              anchorRef={headerMoreTriggerRef}
              returnFocus={() => headerMoreTriggerRef.current}
              items={[
                {
                  id: 'audit_matrix',
                  label: t('checkAllConsistency'),
                  icon: <ShieldIcon size={14} />,
                  disabled: auditing,
                },
              ]}
              onSelect={(id) => {
                setHeaderMoreOpen(false)
                if (id === 'audit_matrix') void handleAuditMatrix()
              }}
              onClose={() => setHeaderMoreOpen(false)}
              anchor={(
                <IconButton
                  ref={headerMoreTriggerRef}
                  variant="ghost"
                  size="sm"
                  staticScale
                  data-accounts-more-menu="true"
                  aria-label={t('accountsMoreActions')}
                  aria-haspopup="menu"
                  aria-expanded={Boolean(stageVisible && headerMoreOpen)}
                  onClick={() => setHeaderMoreOpen((prev) => !prev)}
                >
                  <IconEllipsisOutline16 size={15} />
                </IconButton>
              )}
            />
            )}
          </div>
        }
      />

      {accounts.length === 0 && overviewLoading && !overviewError ? (
        <div className="omnimux-social-skeleton-grid" aria-busy="true" aria-label={t('overviewLoadingTitle')}>
          {[0, 1, 2].map((idx) => (
            <div key={idx} className="omnimux-social-skeleton-card">
              <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-lg" />
              <div className="omnimux-social-skeleton-line" />
              <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-sm" />
            </div>
          ))}
        </div>
      ) : accounts.length === 0 && (overviewError || pollError) ? null : accounts.length === 0 ? (
        <EmptyState
          title={localMatrixEnabled ? t('emptyAccountsTitle') : t('officialCleanEmptyAccountsTitle')}
          description={localMatrixEnabled ? t('emptyAccountsDesc') : t('officialCleanEmptyAccountsDesc')}
          action={
            <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
              {localMatrixEnabled ? t('addAccount') : t('officialConnectBtn')}
            </Button>
          }
        />
      ) : filteredAccounts.length === 0 ? (
        <EmptyState
          title={t('filteredEmptyTitle')}
          description={t('filteredEmptyDesc')}
          action={
            <Button variant="secondary" size="sm" onClick={handleResetFilters}>
              {t('clearFilters')}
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
              busyIds={busyIds}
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
            busyIds={busyIds}
            networkResults={networkResults}
            selectedIds={selectedIds}
            allSelected={allVisibleSelected}
            someSelected={someVisibleSelected}
            onSelect={(row) => setSelectedId(row.id)}
            onToggleSelect={handleToggleSelect}
            onToggleSelectAll={handleToggleSelectAll}
            onToggleAgent={handleToggleAgent}
            onLaunchBrowser={handleLaunchBrowser}
            onProbeLogin={handleProbeLogin}
            onRelogin={handleRelogin}
          />
        </div>
      )}

      <AddAccountModal
        open={addOpen}
        onClose={() => {
          setAddOpen(false)
          setAddDefaults({ runtimeKind: 'browser', deviceId: '' })
        }}
        onSubmit={handleCreateAccount}
        onLoggedIn={() => {
          setAddOpen(false)
          setAddDefaults({ runtimeKind: 'browser', deviceId: '' })
          void reloadAll({ silent: true })
        }}
        onNotify={notify}
        proxies={proxies}
        devices={devices}
        accounts={accounts}
        deviceToolchain={deviceToolchain}
        localMatrixEnabled={localMatrixEnabled}
        officialSignedIn={officialSignedIn}
        initialRuntimeKind={addDefaults.runtimeKind}
        initialDeviceId={addDefaults.deviceId}
        onReloadDevices={() => reloadAll({ silent: true })}
        onOpenDeviceScreen={onOpenDeviceScreen}
        onOfficialConnected={async () => {
          setAddOpen(false)
          await reloadAll({ silent: true })
        }}
        t={t}
        submitting={submittingAdd}
      />

      <AccountInspectorDrawer
        account={selectedAccount}
        proxies={proxies}
        devices={devices}
        accounts={accounts}
        onOpenDeviceScreen={onOpenDeviceScreen}
        onNavigateDevice={onNavigateDevice}
        onLaunchAccount={handleLaunchBrowser}
        t={t}
        reloginRequest={reloginRequest}
        onReloginHandled={() => setReloginRequest(null)}
        onClose={() => setSelectedId(null)}
        onNotify={notify}
        onChanged={() => reloadAll({ silent: true })}
      />

      <ConfirmModal
        open={Boolean(forceSwitchTarget)}
        onClose={() => setForceSwitchTarget(null)}
        title={t('deviceForceSwitchTitle')}
        message={t('deviceForceSwitchDesc').replace(
          '{name}',
          accounts.find((a) => a.id === forceSwitchTarget?.details?.currentAccountId)?.handle ||
            forceSwitchTarget?.details?.currentAccountId ||
            forceSwitchTarget?.details?.purpose ||
            t('deviceStatusBusy'),
        )}
        confirmVariant="primary"
        confirmLabel={t('deviceForceSwitchBtn')}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          const nextTarget = forceSwitchTarget
          setForceSwitchTarget(null)
          if (nextTarget?.account) {
            void handleLaunchBrowser(nextTarget.account, { forceSwitch: true })
          }
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deleteTarget || !busyIds.has(deleteTarget.id)) setDeleteTarget(null)
        }}
        title={deleteTarget ? `${t('confirmDeleteAccountTitle')} ${deleteTarget.handle}` : t('confirmDeleteAccountTitle')}
        message={t('confirmDeleteAccountDesc')}
        confirmVariant="danger"
        confirmLabel={t('deleteAccount')}
        cancelLabel={t('cancel')}
        confirmLoading={Boolean(deleteTarget && busyIds.has(deleteTarget.id))}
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
        onClose={() => {
          if (!batchBusy) setBatchDeleteOpen(false)
        }}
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
