import { Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  IconButton,
  IconPlusOutline16,
  IconRefreshOutline16,
  InputField,
  ModalDialog,
  SearchField,
} from 'dsh-ui-kit'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.js'
import { DeviceCard } from './DeviceCard.jsx'
import { DeviceInspectorDrawer } from './DeviceInspectorDrawer.jsx'
import { DeviceTable } from './DeviceTable.jsx'
import {
  filterDevices,
  getBoundAccountsForDevice,
  getProfileRemainingHours,
  isDeviceNeedsSigning,
  resolveDeviceDisplayState,
  sortDevicesList,
} from './device-view-model.js'
import {
  AlertTriangleIcon,
  BatchLayersIcon,
  CheckMiniIcon,
  GridViewIcon,
  InfoCircleIcon,
  PhoneDeviceIcon,
  SidebarPanelIcon,
  SortOrderIcon,
  TableViewIcon,
} from './icons.jsx'
import { LocalDeviceConnectModal } from './LocalDeviceConnectModal.jsx'
import { formatGroupLabel } from './platforms.js'

export function DevicesTab({
  devices = [],
  deviceGroups = [],
  deviceToolchain = null,
  accounts = [],
  progressTasks = [],
  loading = false,
  overviewError = null,
  stageVisible = true,
  screenOpen = false,
  focusedDeviceId = null,
  onClearFocusedDevice,
  onOpenDeviceScreen,
  onNavigateAccount,
  onAddAccountForDevice,
  onReload,
  onNotify,
  t,
}) {
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [transportFilter, setTransportFilter] = useState('all')
  const [groupFilter, setGroupFilter] = useState('all')
  const [sortBy, setSortBy] = useState('status')
  const [viewMode, setViewMode] = useState('grid')
  const [wallCols, setWallCols] = useState('4')
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState([])
  const [activeDeviceId, setActiveDeviceId] = useState(null)
  const lastClickedIdRef = useRef(null)
  const [busyDeviceId, setBusyDeviceId] = useState(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchMenuOpen, setBatchMenuOpen] = useState(false)
  const batchMenuAnchorRef = useRef(null)
  const [connectOpen, setConnectOpen] = useState(false)
  const [inspectDeviceId, setInspectDeviceId] = useState(null)
  const [inspectInitialTab, setInspectInitialTab] = useState('overview')
  const [inspectAutoDiagnose, setInspectAutoDiagnose] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [detachAccountsOnDelete, setDetachAccountsOnDelete] = useState(false)
  const [batchModal, setBatchModal] = useState(null)
  const [batchInput, setBatchInput] = useState('')
  const [batchMaintEnabled, setBatchMaintEnabled] = useState(true)
  const [batchRemoveOpen, setBatchRemoveOpen] = useState(false)
  const [batchRemoveDetach, setBatchRemoveDetach] = useState(false)
  const [localBatchTaskId, setLocalBatchTaskId] = useState(null)
  const batchInFlightRef = useRef(false)
  const prevActiveBatchIdRef = useRef(null)

  const activeBatchTask = useMemo(
    () => (progressTasks || []).find(
      (item) => item && item.kind === 'device_batch' && String(item.id || '').startsWith('devbatch_') && item.status === 'running',
    ) || null,
    [progressTasks],
  )
  const trackedBatchTaskId = activeBatchTask?.id || localBatchTaskId
  const isBatchBusy = batchBusy || Boolean(activeBatchTask)

  useEffect(() => {
    if (!focusedDeviceId) return
    const exists = devices.some((d) => d.id === focusedDeviceId)
    if (exists) {
      setActiveDeviceId(focusedDeviceId)
      setInspectInitialTab('overview')
      setInspectAutoDiagnose(false)
      setInspectDeviceId(focusedDeviceId)
      onClearFocusedDevice?.()
    }
  }, [focusedDeviceId, devices, onClearFocusedDevice])

  useEffect(() => {
    const valid = new Set(devices.map((d) => d.id))
    setSelectedIds((prev) => {
      const next = prev.filter((id) => valid.has(id))
      return next.length === prev.length ? prev : next
    })
    if (devices.length === 0) {
      setSelectMode(false)
      setBatchMenuOpen(false)
    }
    setActiveDeviceId((prev) => (prev && valid.has(prev) ? prev : (devices[0]?.id || null)))
  }, [devices])

  useEffect(() => {
    if (selectedIds.length === 0) setBatchMenuOpen(false)
  }, [selectedIds.length])

  useEffect(() => {
    const prevId = prevActiveBatchIdRef.current
    const nextId = activeBatchTask?.id || null
    prevActiveBatchIdRef.current = nextId
    if (prevId && !nextId) {
      setLocalBatchTaskId(null)
      void onReload?.()
    }
  }, [activeBatchTask?.id, onReload])

  useEffect(() => {
    if (!localBatchTaskId) return
    const task = progressTasks.find((item) => item && item.id === localBatchTaskId)
    if (task && task.status !== 'running') {
      setLocalBatchTaskId(null)
      void onReload?.()
    }
  }, [progressTasks, localBatchTaskId, onReload])

  useEffect(() => {
    if (selectedIds.length === 0 && !selectMode) return undefined
    const onKeyDown = (e) => {
      if (
        e.key === 'Escape' &&
        !batchMenuOpen &&
        !batchModal &&
        !batchRemoveOpen &&
        !deleteTarget &&
        !connectOpen &&
        !inspectDeviceId
      ) {
        setSelectedIds([])
        setSelectMode(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedIds.length, selectMode, batchMenuOpen, batchModal, batchRemoveOpen, deleteTarget, connectOpen, inspectDeviceId])

  const filteredDevices = useMemo(() => {
    const matched = filterDevices(devices, accounts, {
      search,
      status: statusFilter,
      transport: transportFilter,
      group: groupFilter,
    })
    return sortDevicesList(matched, sortBy)
  }, [devices, accounts, search, statusFilter, transportFilter, groupFilter, sortBy])

  const inspectedDevice = useMemo(
    () => (inspectDeviceId ? devices.find((d) => d.id === inspectDeviceId) || null : null),
    [devices, inspectDeviceId],
  )

  const showStatusFilter = devices.length > 1 || statusFilter !== 'all'
  const distinctTransports = useMemo(
    () => new Set(devices.map((d) => d.transport).filter(Boolean)),
    [devices],
  )
  const showTransportFilter = distinctTransports.size > 1 || transportFilter !== 'all'
  const customGroups = useMemo(() => {
    const set = new Set(deviceGroups)
    for (const d of devices) {
      if (d?.group && d.group !== 'default') set.add(d.group)
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }, [devices, deviceGroups])
  const showGroupFilter = customGroups.length > 0 || groupFilter !== 'all'

  const statusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'ready', label: t('deviceStatusReady') },
    { value: 'in_use', label: t('deviceStatusBusy') },
    { value: 'needs_action', label: t('deviceStatusNeedsAction') },
    { value: 'maintenance', label: t('deviceStatusMaintenance') },
    { value: 'offline', label: t('deviceStatusOffline') },
  ]

  const transportOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'usb', label: t('deviceTransportUsb') },
    { value: 'wifi', label: t('deviceTransportWifi') },
  ]

  const groupOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'default', label: formatGroupLabel('default', t) },
    ...customGroups.map((g) => ({ value: g, label: g })),
  ]

  const colOptions = [
    { value: '2', label: t('deviceWallCols2') },
    { value: '3', label: t('deviceWallCols3') },
    { value: '4', label: t('deviceWallCols4') },
    { value: '5', label: t('deviceWallCols5') },
  ]

  const iphoneControlAvailable = Boolean(
    deviceToolchain?.iphoneControl?.runningInstances > 0 || deviceToolchain?.iphoneControl?.binary?.installed,
  )

  const toolchainWarning = useMemo(() => {
    if (!deviceToolchain || iphoneControlAvailable) return null
    if (!deviceToolchain.supported) return t('deviceToolchainWarnTitle')
    if (deviceToolchain.tools?.iproxy?.available === false) return t('deviceToolchainMissingIproxy')
    if (deviceToolchain.tools?.devicectl?.available === false) return t('deviceToolchainMissingDevicectl')
    return null
  }, [deviceToolchain, iphoneControlAvailable, t])

  const handleToggleSelect = (device, shiftKey = false) => {
    const targetId = device.id
    if (shiftKey && lastClickedIdRef.current && filteredDevices.length > 0) {
      const ids = filteredDevices.map((d) => d.id)
      const fromIdx = ids.indexOf(lastClickedIdRef.current)
      const toIdx = ids.indexOf(targetId)
      if (fromIdx !== -1 && toIdx !== -1) {
        const [start, end] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx]
        const slice = ids.slice(start, end + 1)
        setSelectedIds((prev) => [...new Set([...prev, ...slice])])
        setSelectMode(true)
        lastClickedIdRef.current = targetId
        return
      }
    }
    lastClickedIdRef.current = targetId
    setSelectedIds((prev) => {
      const next = prev.includes(targetId) ? prev.filter((id) => id !== targetId) : [...prev, targetId]
      if (next.length > 0) setSelectMode(true)
      return next
    })
  }

  const handleToggleSelectAll = (wantAll) => {
    const visibleIds = filteredDevices.map((d) => d.id)
    if (wantAll) {
      setSelectedIds((prev) => [...new Set([...prev, ...visibleIds])])
      if (visibleIds.length > 0) setSelectMode(true)
    } else {
      const visibleSet = new Set(visibleIds)
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)))
    }
  }

  const handleFocusRow = (dev) => {
    setActiveDeviceId(dev.id)
    if (typeof document !== 'undefined') {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(dev.id)
        : String(dev.id).replace(/"/g, '\\"')
      const target = document.querySelector(`[data-device-card="${escaped}"]`)
      target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
  }

  const openInspector = (dev, tab = 'overview', autoDiagnose = false) => {
    setActiveDeviceId(dev.id)
    setInspectInitialTab(tab)
    setInspectAutoDiagnose(autoDiagnose)
    setInspectDeviceId(dev.id)
  }

  const runSingleAction = async (deviceId, fn) => {
    setBusyDeviceId(deviceId)
    try {
      await fn()
      await onReload?.()
    } catch (err) {
      onNotify?.(err?.message || String(err), true)
    } finally {
      setBusyDeviceId(null)
    }
  }

  const runBatch = async (payload) => {
    if (batchInFlightRef.current || activeBatchTask) return null
    batchInFlightRef.current = true
    setBatchBusy(true)
    try {
      const res = await api.batchDevices(payload)
      if (res?.accepted && res?.taskId) {
        setLocalBatchTaskId(res.taskId)
      } else {
        await onReload?.()
      }
      return res
    } catch (err) {
      onNotify?.(err?.message || String(err), true)
      return null
    } finally {
      batchInFlightRef.current = false
      setBatchBusy(false)
    }
  }

  const batchMenuItems = [
    { id: 'health', label: t('deviceBatchHealthBtn') },
    { id: 'wake', label: t('deviceScreenWake') },
    { id: 'home', label: t('deviceScreenHome') },
    { id: 'group', label: t('deviceBatchGroupBtn') },
    { id: 'exitTag', label: t('deviceBatchExitBtn') },
    { id: 'maintenance', label: t('deviceBatchMaintBtn') },
    { type: 'separator', id: 'sep-batch' },
    { id: 'disconnect', label: t('deviceDisconnectAction') },
    { id: 'remove', label: t('deviceDeleteAction'), danger: true },
  ]

  const handleBatchMenuSelect = (id) => {
    setBatchMenuOpen(false)
    if (selectedIds.length === 0) return
    if (id === 'health') {
      void runBatch({ operation: 'health', deviceIds: selectedIds, async: true })
    } else if (id === 'wake') {
      void runBatch({ operation: 'wake', deviceIds: selectedIds })
    } else if (id === 'home') {
      void runBatch({ operation: 'home', deviceIds: selectedIds })
    } else if (id === 'group') {
      setBatchInput('')
      setBatchModal('group')
    } else if (id === 'exitTag') {
      setBatchInput('')
      setBatchModal('exitTag')
    } else if (id === 'maintenance') {
      setBatchInput('')
      setBatchMaintEnabled(true)
      setBatchModal('maintenance')
    } else if (id === 'disconnect') {
      void runBatch({ operation: 'disconnect', deviceIds: selectedIds })
    } else if (id === 'remove') {
      setBatchRemoveDetach(false)
      setBatchRemoveOpen(true)
    }
  }

  const emptyStateNode = overviewError && devices.length === 0 ? (
    <EmptyState
      icon={<PhoneDeviceIcon size={24} />}
      title={t('overviewLoadError')}
      description={overviewError}
      action={
        <Button variant="primary" size="sm" onClick={() => onReload?.()}>
          {t('retryAction')}
        </Button>
      }
      compact
    />
  ) : devices.length > 0 && filteredDevices.length === 0 ? (
    <EmptyState
      icon={<PhoneDeviceIcon size={24} />}
      title={t('deviceFilterEmptyTitle')}
      description={t('deviceFilterEmptyDesc')}
      action={
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setSearch('')
            setStatusFilter('all')
            setTransportFilter('all')
            setGroupFilter('all')
          }}
        >
          {t('deviceResetFilterBtn')}
        </Button>
      }
      compact
    />
  ) : (
    <EmptyState
      icon={<PhoneDeviceIcon size={24} />}
      title={t('deviceEmptyTitle')}
      description={deviceToolchain?.supported === false ? t('deviceEmptyDescNonMac') : t('deviceEmptyDescMac')}
      action={
        <Button
          variant="primary"
          size="sm"
          data-device-empty-add="true"
          onClick={() => setConnectOpen(true)}
        >
          {t('deviceAttachBtn')}
        </Button>
      }
      compact
    />
  )

  return (
    <div className="omnimux-social-devices-tab omnimux-social-device-workbench" data-tab-panel="devices">
      <div className="omnimux-social-device-wb-bar">
        <div className="omnimux-social-device-wb-left">
          {viewMode === 'grid' && devices.length > 0 && (
            <IconButton
              variant="outline"
              size="sm"
              tooltipSide="bottom"
              data-device-sidebar-toggle="true"
              aria-label={t('deviceSidebarToggle')}
              aria-expanded={sidebarOpen}
              onClick={() => setSidebarOpen((v) => !v)}
            >
              <SidebarPanelIcon size={15} />
            </IconButton>
          )}
          <div className="omnimux-social-device-wb-search">
            <SearchField
              value={search}
              placeholder={t('deviceSearchPlaceholder')}
              onValueChange={setSearch}
            />
          </div>
          {showStatusFilter && (
            <DropdownSelect
              prefix={t('filterPrefixStatus')}
              value={statusFilter}
              options={statusOptions}
              onChange={setStatusFilter}
              aria-label={t('colStatus')}
            />
          )}
          {showTransportFilter && (
            <DropdownSelect
              prefix={t('deviceColTransport')}
              value={transportFilter}
              options={transportOptions}
              onChange={setTransportFilter}
              aria-label={t('deviceColTransport')}
            />
          )}
          {devices.length > 0 && (
            <Button
              variant={selectMode ? 'secondary' : 'outline'}
              size="sm"
              data-device-select-mode="true"
              aria-pressed={selectMode}
              onClick={() => {
                setSelectMode((prev) => {
                  const next = !prev
                  if (!next) {
                    setSelectedIds([])
                    setBatchMenuOpen(false)
                  }
                  return next
                })
              }}
            >
              {t('deviceSelectModeBtn')}
            </Button>
          )}
        </div>

        <div className="omnimux-social-device-wb-right">
          {devices.length > 0 && (selectMode || selectedIds.length > 0) && (
            <div data-batch-bar={selectedIds.length > 0 ? 'true' : undefined}>
              <Menu
                open={batchMenuOpen}
                portal
                dense
                align="end"
                anchorRef={batchMenuAnchorRef}
                returnFocus={() => batchMenuAnchorRef.current}
                items={batchMenuItems}
                onSelect={handleBatchMenuSelect}
                onClose={() => setBatchMenuOpen(false)}
                anchor={
                  <Button
                    ref={batchMenuAnchorRef}
                    variant={selectedIds.length > 0 ? 'secondary' : 'outline'}
                    size="sm"
                    disabled={isBatchBusy || selectedIds.length === 0}
                    leadingIcon={<BatchLayersIcon size={14} />}
                    data-batch-trigger="true"
                    data-batch-task-id={trackedBatchTaskId || undefined}
                    aria-expanded={batchMenuOpen}
                    onClick={() => setBatchMenuOpen((v) => !v)}
                  >
                    {selectedIds.length > 0
                      ? t('deviceBatchBtnCount').replace('{n}', String(selectedIds.length))
                      : t('deviceBatchBtn')}
                  </Button>
                }
              />
            </div>
          )}

          {viewMode === 'grid' && devices.length > 0 && (
            <div className="omnimux-social-device-cols-wrap" data-device-cols-select="true">
              <DropdownSelect
                value={wallCols}
                options={colOptions}
                onChange={setWallCols}
                aria-label={t('deviceWallColsLabel')}
              />
            </div>
          )}

          <div className="omnimux-social-seg-group omnimux-social-seg-icons" role="group" aria-label={t('deviceViewModeLabel')}>
            <Tooltip label={t('viewCards')} side="bottom" delayMs={260}>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn omnimux-social-seg-icon-btn"
                data-device-view="grid"
                data-active={viewMode === 'grid' ? 'true' : 'false'}
                aria-label={t('viewCards')}
                aria-pressed={viewMode === 'grid'}
                onClick={() => setViewMode('grid')}
              >
                <GridViewIcon size={14} />
              </Button>
            </Tooltip>
            <Tooltip label={t('viewTable')} side="bottom" delayMs={260}>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn omnimux-social-seg-icon-btn"
                data-device-view="table"
                data-active={viewMode === 'table' ? 'true' : 'false'}
                aria-label={t('viewTable')}
                aria-pressed={viewMode === 'table'}
                onClick={() => setViewMode('table')}
              >
                <TableViewIcon size={14} />
              </Button>
            </Tooltip>
          </div>

          {devices.length > 0 && (
            <IconButton
              variant="outline"
              size="sm"
              disabled={isBatchBusy}
              data-device-check-all="true"
              aria-label={t('deviceBatchHealthAllBtn')}
              title={t('deviceBatchHealthAllBtn')}
              onClick={() =>
                runBatch({
                  operation: 'health',
                  deviceIds: filteredDevices.map((d) => d.id),
                  async: true,
                })
              }
            >
              <IconRefreshOutline16 size={15} />
            </IconButton>
          )}

          <Button
            variant="primary"
            size="sm"
            leadingIcon={<IconPlusOutline16 size={14} />}
            data-device-add-btn="true"
            aria-label={t('deviceAttachBtn')}
            onClick={() => setConnectOpen(true)}
          >
            {t('deviceAddShortBtn')}
          </Button>
        </div>
      </div>

      {toolchainWarning && (
        <div className="omnimux-social-device-pad-pane">
          <div className="omnimux-social-banner" data-tone="warn" role="status">
            <div className="omnimux-social-banner-copy">
              <div className="omnimux-social-banner-title">{toolchainWarning}</div>
            </div>
          </div>
        </div>
      )}

      {filteredDevices.length === 0 ? (
        <div className="omnimux-social-device-pad-pane">
          {emptyStateNode}
        </div>
      ) : viewMode === 'table' ? (
        <div className="omnimux-social-device-pad-pane">
          <DeviceTable
            devices={filteredDevices}
            accounts={accounts}
            selectedIds={selectedIds}
            isDeviceBusy={(id) => busyDeviceId === id}
            loading={loading}
            emptyContent={emptyStateNode}
            t={t}
            onToggleSelect={handleToggleSelect}
            onToggleSelectAll={handleToggleSelectAll}
            onInspect={(dev) => openInspector(dev, 'overview', false)}
            onOpenScreen={(dev) => onOpenDeviceScreen?.(dev)}
          />
        </div>
      ) : (
        <div className="omnimux-social-device-wb-body">
          <aside
            className="omnimux-social-device-sidebar"
            data-device-sidebar="true"
            data-collapsed={sidebarOpen ? 'false' : 'true'}
            aria-hidden={!sidebarOpen || undefined}
            aria-label={t('deviceSidebarListAria')}
          >
            <div className="omnimux-social-device-sidebar-head">
              <div className="omnimux-social-device-sidebar-head-left">
                {showGroupFilter && (
                  <DropdownSelect
                    value={groupFilter}
                    options={groupOptions}
                    onChange={setGroupFilter}
                    aria-label={t('deviceColGroup')}
                  />
                )}
                <span className="omnimux-social-device-sidebar-count">
                  {t('deviceSidebarCount').replace('{n}', String(filteredDevices.length))}
                </span>
              </div>
              {devices.length > 1 && (
                <IconButton
                  variant="ghost"
                  size="xs"
                  tooltipSide="top"
                  data-device-sort-toggle="true"
                  aria-label={sortBy === 'status' ? t('deviceSortByName') : t('deviceSortByStatus')}
                  onClick={() => setSortBy((v) => (v === 'status' ? 'name' : 'status'))}
                >
                  <SortOrderIcon size={14} />
                </IconButton>
              )}
            </div>

            <div className="omnimux-social-device-sidebar-list">
              {filteredDevices.map((dev) => {
                const displayName = dev.name || dev.model || dev.id
                const state = resolveDeviceDisplayState(dev, t)
                const checked = selectedIds.includes(dev.id)
                const showCheck = selectMode || checked
                const expiryHours = getProfileRemainingHours(dev)
                const needsSign = state.key === 'needs_action' && isDeviceNeedsSigning(dev)
                const subParts = [
                  dev.osVersion ? `iOS ${dev.osVersion}` : null,
                  dev.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb'),
                  typeof dev.batteryLevel === 'number' ? `${dev.batteryLevel}%` : null,
                ].filter(Boolean)

                return (
                  <div
                    key={dev.id}
                    className="omnimux-social-device-sidebar-row"
                    data-device-list-row={dev.id}
                    data-active={filteredDevices.length > 1 && activeDeviceId === dev.id ? 'true' : undefined}
                    tabIndex={0}
                    onClick={() => handleFocusRow(dev)}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault()
                        handleFocusRow(dev)
                      }
                    }}
                  >
                    {showCheck ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        staticScale
                        role="checkbox"
                        aria-checked={checked}
                        aria-label={`${t('deviceSelectItem')} ${displayName}`}
                        data-device-sidebar-check={dev.id}
                        className="omnimux-social-circle-check"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleToggleSelect(dev, Boolean(e.shiftKey))
                        }}
                      >
                        <CheckMiniIcon size={11} />
                      </Button>
                    ) : (
                      <span
                        className="omnimux-social-device-sidebar-lead"
                        data-tone={state.key === 'needs_action' ? 'warn' : undefined}
                        aria-hidden="true"
                      >
                        {state.key === 'needs_action' ? <AlertTriangleIcon size={14} /> : <PhoneDeviceIcon size={15} />}
                      </span>
                    )}

                    <div className="omnimux-social-device-sidebar-main">
                      <span className="omnimux-social-device-sidebar-name" title={displayName}>
                        {displayName}
                      </span>
                      <span className="omnimux-social-device-sidebar-meta">{subParts.join('  ')}</span>
                    </div>

                    <div className="omnimux-social-device-sidebar-end">
                      {needsSign ? (
                        <span className="omnimux-social-device-sidebar-warn">{t('deviceNeedsSignShort')}</span>
                      ) : expiryHours !== null ? (
                        <span className="omnimux-social-device-sidebar-warn">
                          {expiryHours === 0
                            ? t('deviceProfileExpiredShort')
                            : t('deviceProfileExpiryShort').replace('{h}', String(expiryHours))}
                        </span>
                      ) : (
                        <IconButton
                          variant="ghost"
                          size="xs"
                          className="omnimux-social-device-sidebar-info"
                          aria-label={`${t('inspectAction')} ${displayName}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            openInspector(dev, 'overview', false)
                          }}
                        >
                          <InfoCircleIcon size={13} />
                        </IconButton>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </aside>

          <section className="omnimux-social-device-wall-pane" aria-label={t('devicePhoneWallAria')}>
            <div
              className="omnimux-social-apple-wall"
              data-cols={wallCols}
              data-selecting={selectMode || selectedIds.length > 0 ? 'true' : undefined}
            >
              {filteredDevices.map((dev, index) => (
                <DeviceCard
                  key={dev.id}
                  device={dev}
                  accounts={accounts}
                  tileIndex={index}
                  active={filteredDevices.length > 1 && activeDeviceId === dev.id}
                  selected={selectedIds.includes(dev.id)}
                  selecting={selectMode || selectedIds.length > 0}
                  pausePolling={Boolean(connectOpen || inspectDeviceId || screenOpen || !stageVisible)}
                  busy={busyDeviceId === dev.id}
                  t={t}
                  onFocus={(d) => setActiveDeviceId(d.id)}
                  onToggleSelect={handleToggleSelect}
                  onInspect={(d) => openInspector(d, 'overview', false)}
                  onOpenScreen={(d) => onOpenDeviceScreen?.(d)}
                  onHealthCheck={(d) => runSingleAction(d.id, () => api.getDeviceHealth(d.id))}
                  onDiagnose={(d) => openInspector(d, 'diagnostics', true)}
                  onHome={(d) => runSingleAction(d.id, () => api.deviceAction(d.id, { action: 'home' }))}
                  onWake={(d) => runSingleAction(d.id, () => api.deviceAction(d.id, { action: 'wake' }))}
                  onNotify={onNotify}
                />
              ))}

              <div className="omnimux-social-apple-add-col">
                <span className="omnimux-social-apple-add-spacer" aria-hidden="true" />
                <Button
                  variant="ghost"
                  staticScale
                  className="omnimux-social-apple-add-slot"
                  data-device-add-slot="true"
                  onClick={() => setConnectOpen(true)}
                >
                  <span className="omnimux-social-apple-add-icon">
                    <IconPlusOutline16 size={18} />
                  </span>
                  <span className="omnimux-social-apple-add-label">{t('deviceAddSlotLabel')}</span>
                </Button>
              </div>
            </div>
          </section>
        </div>
      )}

      <LocalDeviceConnectModal
        open={connectOpen}
        toolchain={deviceToolchain}
        existingDevices={devices}
        onClose={() => setConnectOpen(false)}
        onNotify={onNotify}
        onAdded={async () => {
          setConnectOpen(false)
          await onReload?.()
        }}
        t={t}
      />

      <DeviceInspectorDrawer
        device={inspectedDevice}
        accounts={accounts}
        devices={devices}
        open={Boolean(inspectedDevice)}
        initialTab={inspectInitialTab}
        autoDiagnose={inspectAutoDiagnose}
        onClose={() => {
          setInspectDeviceId(null)
          setInspectAutoDiagnose(false)
        }}
        onOpenScreen={onOpenDeviceScreen}
        onReload={onReload}
        onNotify={onNotify}
        onNavigateAccount={onNavigateAccount}
        onAddAccountForDevice={onAddAccountForDevice}
        t={t}
      />

      <ModalDialog
        open={Boolean(batchModal)}
        onClose={() => setBatchModal(null)}
        title={
          batchModal === 'group'
            ? t('deviceBatchGroupTitle')
            : batchModal === 'exitTag'
              ? t('deviceBatchExitTitle')
              : t('deviceBatchMaintTitle')
        }
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setBatchModal(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={batchBusy}
              onClick={async () => {
                const mode = batchModal
                const val = batchInput.trim()
                setBatchModal(null)
                if (mode === 'group') {
                  await runBatch({
                    operation: 'update_meta',
                    deviceIds: selectedIds,
                    group: val || 'default',
                  })
                } else if (mode === 'exitTag') {
                  await runBatch({
                    operation: 'update_meta',
                    deviceIds: selectedIds,
                    exitTag: val || null,
                  })
                } else if (mode === 'maintenance') {
                  await runBatch({
                    operation: 'set_maintenance',
                    deviceIds: selectedIds,
                    maintenance: batchMaintEnabled,
                    reason: val || undefined,
                  })
                }
              }}
            >
              {t('deviceBatchConfirmBtn')}
            </Button>
          </>
        }
      >
        <div className="omnimux-social-form">
          {batchModal === 'maintenance' && (
            <div className="omnimux-social-list-row">
              <span className="omnimux-social-field-label">{t('deviceMaintenanceTitle')}</span>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-switch"
                role="switch"
                aria-checked={batchMaintEnabled}
                aria-label={t('deviceMaintenanceTitle')}
                onClick={() => setBatchMaintEnabled((v) => !v)}
              >
                <span className="omnimux-social-switch-thumb" />
              </Button>
            </div>
          )}
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">
              {batchModal === 'group'
                ? t('deviceGroupLabel')
                : batchModal === 'exitTag'
                  ? t('deviceExitTagLabel')
                  : t('deviceMaintenanceReasonLabel')}
            </label>
            <InputField
              value={batchInput}
              placeholder={
                batchModal === 'group'
                  ? t('deviceGroupPlaceholder')
                  : batchModal === 'exitTag'
                    ? t('deviceExitTagPlaceholder')
                    : t('deviceMaintenanceReasonPlaceholder')
              }
              onChange={(e) => setBatchInput(e.target.value)}
            />
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={batchRemoveOpen}
        onClose={() => setBatchRemoveOpen(false)}
        title={t('deviceBatchRemoveTitle')}
        confirmLabel={t('deviceDeleteAction')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        onConfirm={async () => {
          const detachAccounts = batchRemoveDetach
          setBatchRemoveOpen(false)
          const res = await runBatch({
            operation: 'remove',
            deviceIds: selectedIds,
            confirm: true,
            detachAccounts,
          })
          if (res?.ok) {
            setSelectedIds([])
            setSelectMode(false)
          }
        }}
      >
        <div className="omnimux-social-kv-list">
          <p className="omnimux-social-subline">
            {t('deviceBatchRemoveDesc').replace('{n}', String(selectedIds.length))}
          </p>
          <div className="omnimux-social-list-row omnimux-social-confirm-extra">
            <span className="omnimux-social-subline">{t('deviceBatchRemoveDetachLabel')}</span>
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-switch"
              role="switch"
              aria-checked={batchRemoveDetach}
              aria-label={t('deviceBatchRemoveDetachLabel')}
              onClick={() => setBatchRemoveDetach((v) => !v)}
            >
              <span className="omnimux-social-switch-thumb" />
            </Button>
          </div>
        </div>
      </ConfirmModal>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={t('deviceDeleteConfirmTitle')}
        confirmLabel={t('deviceDeleteAction')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        onConfirm={async () => {
          const target = deleteTarget
          const detachAccounts = detachAccountsOnDelete
          setDeleteTarget(null)
          if (!target) return
          await runSingleAction(target.id, () =>
            api.deleteDevice(target.id, true, { detachAccounts }),
          )
        }}
      >
        <div className="omnimux-social-kv-list">
          <p className="omnimux-social-subline">{t('deviceDeleteConfirmDesc')}</p>
          {(deleteTarget &&
            (getBoundAccountsForDevice(deleteTarget.id, accounts).length || Number(deleteTarget.boundAccountCount || 0))) > 0 && (() => {
            const deleteBoundCount =
              getBoundAccountsForDevice(deleteTarget.id, accounts).length || Number(deleteTarget.boundAccountCount || 0)
            return (
              <div className="omnimux-social-list-row omnimux-social-confirm-extra">
                <span className="omnimux-social-subline">
                  {t('deviceDeleteDetachLabel').replace('{n}', String(deleteBoundCount))}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-switch"
                  role="switch"
                  aria-checked={detachAccountsOnDelete}
                  aria-label={t('deviceDeleteDetachLabel').replace('{n}', String(deleteBoundCount))}
                  data-device-detach-switch={deleteTarget.id}
                  onClick={() => setDetachAccountsOnDelete((v) => !v)}
                >
                  <span className="omnimux-social-switch-thumb" />
                </Button>
              </div>
            )
          })()}
        </div>
      </ConfirmModal>
    </div>
  )
}
