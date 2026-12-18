import { Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconButton,
  IconCloseOutline16,
  IconEllipsisOutline16,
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
import { filterDevices, getBoundAccountsForDevice } from './device-view-model.js'
import {
  FolderTagIcon,
  GlobePinIcon,
  GridViewIcon,
  HomeButtonIcon,
  MaintenanceWrenchIcon,
  PhoneDeviceIcon,
  TableViewIcon,
  UnlockIcon,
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
  const [viewMode, setViewMode] = useState('grid')
  const [selectedIds, setSelectedIds] = useState([])
  const lastClickedIdRef = useRef(null)
  const [busyDeviceId, setBusyDeviceId] = useState(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [inspectDeviceId, setInspectDeviceId] = useState(null)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuAnchorRef = useRef(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [detachAccountsOnDelete, setDetachAccountsOnDelete] = useState(false)
  const [batchModal, setBatchModal] = useState(null)
  const [batchInput, setBatchInput] = useState('')
  const [batchMaintEnabled, setBatchMaintEnabled] = useState(true)
  const [batchRemoveOpen, setBatchRemoveOpen] = useState(false)
  const [batchRemoveDetach, setBatchRemoveDetach] = useState(false)
  const [trackedBatchTaskId, setTrackedBatchTaskId] = useState(null)

  useEffect(() => {
    if (!focusedDeviceId) return
    const exists = devices.some((d) => d.id === focusedDeviceId)
    if (exists) {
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
  }, [devices])

  useEffect(() => {
    if (!trackedBatchTaskId) return
    const task = progressTasks.find((item) => item && item.id === trackedBatchTaskId)
    if (task && task.status !== 'running') {
      setTrackedBatchTaskId(null)
      void onReload?.()
    }
  }, [progressTasks, trackedBatchTaskId, onReload])

  useEffect(() => {
    if (selectedIds.length === 0) return undefined
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !batchModal && !batchRemoveOpen && !deleteTarget && !connectOpen && !inspectDeviceId) {
        setSelectedIds([])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedIds.length, batchModal, batchRemoveOpen, deleteTarget, connectOpen, inspectDeviceId])

  const filteredDevices = useMemo(
    () =>
      filterDevices(devices, accounts, {
        search,
        status: statusFilter,
        transport: transportFilter,
        group: groupFilter,
      }),
    [devices, accounts, search, statusFilter, transportFilter, groupFilter],
  )

  const inspectedDevice = useMemo(
    () => (inspectDeviceId ? devices.find((d) => d.id === inspectDeviceId) || null : null),
    [devices, inspectDeviceId],
  )

  const showStatusFilter = devices.length > 0 || statusFilter !== 'all'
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

  const toolchainWarning = useMemo(() => {
    if (!deviceToolchain) return null
    if (!deviceToolchain.supported) return t('deviceToolchainWarnTitle')
    if (deviceToolchain.tools?.iproxy?.available === false) return t('deviceToolchainMissingIproxy')
    if (deviceToolchain.tools?.devicectl?.available === false) return t('deviceToolchainMissingDevicectl')
    return null
  }, [deviceToolchain, t])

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
        lastClickedIdRef.current = targetId
        return
      }
    }
    lastClickedIdRef.current = targetId
    setSelectedIds((prev) =>
      prev.includes(targetId) ? prev.filter((id) => id !== targetId) : [...prev, targetId],
    )
  }

  const handleToggleSelectAll = (wantAll) => {
    const visibleIds = filteredDevices.map((d) => d.id)
    if (wantAll) {
      setSelectedIds((prev) => [...new Set([...prev, ...visibleIds])])
    } else {
      const visibleSet = new Set(visibleIds)
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)))
    }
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
    setBatchBusy(true)
    try {
      const res = await api.batchDevices(payload)
      if (res?.accepted && res?.taskId) {
        setTrackedBatchTaskId(res.taskId)
      } else {
        await onReload?.()
      }
      return res
    } catch (err) {
      onNotify?.(err?.message || String(err), true)
      return null
    } finally {
      setBatchBusy(false)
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
    <div className="omnimux-social-devices-tab" data-tab-panel="devices">
      <FilterBar
        className="omnimux-social-filterbar"
        search={
          <SearchField
            value={search}
            placeholder={t('deviceSearchPlaceholder')}
            onValueChange={setSearch}
          />
        }
        filters={
          <>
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
                value={transportFilter}
                options={transportOptions}
                onChange={setTransportFilter}
                aria-label={t('deviceColTransport')}
              />
            )}
            {showGroupFilter && (
              <DropdownSelect
                prefix={t('filterPrefixGroup')}
                value={groupFilter}
                options={groupOptions}
                onChange={setGroupFilter}
                aria-label={t('deviceColGroup')}
              />
            )}
          </>
        }
        actions={
          <div className="omnimux-social-row">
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
                disabled={batchBusy}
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
        }
      />

      {toolchainWarning && (
        <div className="omnimux-social-banner" data-tone="warn" role="status">
          <div className="omnimux-social-banner-copy">
            <div className="omnimux-social-banner-title">{toolchainWarning}</div>
          </div>
        </div>
      )}

      {filteredDevices.length === 0 ? (
        emptyStateNode
      ) : viewMode === 'table' ? (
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
          onInspect={(dev) => setInspectDeviceId(dev.id)}
          onOpenScreen={(dev) => onOpenDeviceScreen?.(dev)}
        />
      ) : (
        <div
          className="omnimux-social-card-grid omnimux-social-device-grid"
          data-selecting={selectedIds.length > 0 ? 'true' : undefined}
        >
          {filteredDevices.map((dev) => (
            <DeviceCard
              key={dev.id}
              device={dev}
              accounts={accounts}
              selected={selectedIds.includes(dev.id)}
              selecting={selectedIds.length > 0}
              busy={busyDeviceId === dev.id}
              t={t}
              onToggleSelect={handleToggleSelect}
              onInspect={(d) => setInspectDeviceId(d.id)}
              onOpenScreen={(d) => onOpenDeviceScreen?.(d)}
              onHealthCheck={(d) => runSingleAction(d.id, () => api.getDeviceHealth(d.id))}
              onDiagnose={(d) => {
                setInspectDeviceId(d.id)
                void runSingleAction(d.id, () => api.diagnoseDevice(d.id))
              }}
              onToggleMaintenance={(d) =>
                runSingleAction(d.id, () => api.setDeviceMaintenance(d.id, { maintenance: !d.maintenance }))
              }
              onDisconnect={(d) => runSingleAction(d.id, () => api.disconnectDevice(d.id))}
              onDelete={(d) => {
                setDetachAccountsOnDelete(false)
                setDeleteTarget(d)
              }}
            />
          ))}
        </div>
      )}

      {/* Apple Floating Pill Multi-Select Bar */}
      {selectedIds.length > 0 && (
        <div
          className="omnimux-social-batch-bar omnimux-social-device-batch-pill"
          data-batch-bar="true"
          role="region"
          aria-label={t('deviceBatchBarAria')}
        >
          <span className="omnimux-social-batch-count">
            {t('deviceSelectedCount').replace('{n}', String(selectedIds.length))}
          </span>
          <IconButton
            variant="ghost"
            size="xs"
            aria-label={t('deviceClearSelectionBtn')}
            title={t('deviceClearSelectionBtn')}
            onClick={() => setSelectedIds([])}
          >
            <IconCloseOutline16 size={14} />
          </IconButton>
          <span className="omnimux-social-batch-divider" />
          <IconButton
            variant="ghost"
            size="xs"
            disabled={batchBusy}
            data-batch-op="health"
            aria-label={t('deviceBatchHealthBtn')}
            title={t('deviceBatchHealthBtn')}
            onClick={() => runBatch({ operation: 'health', deviceIds: selectedIds, async: true })}
          >
            <IconRefreshOutline16 size={15} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="xs"
            disabled={batchBusy}
            data-batch-op="wake"
            aria-label={t('deviceScreenWake')}
            title={t('deviceScreenWake')}
            onClick={() => runBatch({ operation: 'wake', deviceIds: selectedIds })}
          >
            <UnlockIcon size={15} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="xs"
            disabled={batchBusy}
            data-batch-op="home"
            aria-label={t('deviceScreenHome')}
            title={t('deviceScreenHome')}
            onClick={() => runBatch({ operation: 'home', deviceIds: selectedIds })}
          >
            <HomeButtonIcon size={15} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="xs"
            disabled={batchBusy}
            aria-label={t('deviceBatchGroupBtn')}
            title={t('deviceBatchGroupBtn')}
            onClick={() => {
              setBatchInput('')
              setBatchModal('group')
            }}
          >
            <FolderTagIcon size={15} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="xs"
            disabled={batchBusy}
            aria-label={t('deviceBatchExitBtn')}
            title={t('deviceBatchExitBtn')}
            onClick={() => {
              setBatchInput('')
              setBatchModal('exitTag')
            }}
          >
            <GlobePinIcon size={15} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="xs"
            disabled={batchBusy}
            aria-label={t('deviceBatchMaintBtn')}
            title={t('deviceBatchMaintBtn')}
            onClick={() => {
              setBatchInput('')
              setBatchMaintEnabled(true)
              setBatchModal('maintenance')
            }}
          >
            <MaintenanceWrenchIcon size={15} />
          </IconButton>
          <Menu
            open={moreMenuOpen}
            portal
            dense
            align="end"
            anchorRef={moreMenuAnchorRef}
            returnFocus={() => moreMenuAnchorRef.current}
            items={[
              { id: 'disconnect', label: t('deviceDisconnectAction') },
              { id: 'remove', label: t('deviceDeleteAction'), danger: true },
            ]}
            onSelect={(id) => {
              setMoreMenuOpen(false)
              if (id === 'disconnect') {
                void runBatch({ operation: 'disconnect', deviceIds: selectedIds })
              } else if (id === 'remove') {
                setBatchRemoveDetach(false)
                setBatchRemoveOpen(true)
              }
            }}
            onClose={() => setMoreMenuOpen(false)}
            anchor={
              <IconButton
                ref={moreMenuAnchorRef}
                variant="ghost"
                size="xs"
                aria-label={t('deviceBatchMoreBtn')}
                title={t('deviceBatchMoreBtn')}
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((v) => !v)}
              >
                <IconEllipsisOutline16 size={15} />
              </IconButton>
            }
          />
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
        onClose={() => setInspectDeviceId(null)}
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
          if (res?.ok) setSelectedIds([])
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
