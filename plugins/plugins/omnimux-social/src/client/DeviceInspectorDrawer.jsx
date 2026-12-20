import {
  Badge,
  Button,
  ConfirmModal,
  copyToClipboard,
  Drawer,
  DropdownSelect,
  IconButton,
  IconRefreshOutline16,
  InputField,
  Tabs,
} from 'dsh-ui-kit'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { api } from './api.js'
import {
  formatControlModeLabel,
  formatEndpointSummary,
  formatProfileExpiryText,
  getProfileRemainingHours,
  isNativeControlMode,
  resolveDeviceDisplayState,
  summarizeDeviceConsistency,
} from './device-view-model.js'
import {
  AlertTriangleIcon,
  BatteryIcon,
  CheckCircleIcon,
  FolderTagIcon,
  HomeButtonIcon,
  MaintenanceWrenchIcon,
  OfflineSlashIcon,
  PhoneDeviceIcon,
  PulseActivityIcon,
  ScreenMirrorIcon,
  StethoscopeIcon,
  UnlockIcon,
  UsbIcon,
  WifiIcon,
} from './icons.jsx'
import { formatGroupLabel, PlatformBadge, resolvePlatformInfo } from './platforms.js'

const DIAG_STEP_BADGE = {
  pass: { variant: 'success', key: 'deviceDiagPass' },
  warn: { variant: 'warning', key: 'deviceDiagWarn' },
  fail: { variant: 'error', key: 'deviceDiagFail' },
  skip: { variant: 'neutral', key: 'deviceDiagSkip' },
}

export function DeviceInspectorDrawer({
  device,
  accounts = [],
  devices = [],
  open,
  initialTab = 'overview',
  autoDiagnose = false,
  onClose,
  onOpenScreen,
  onReload,
  onNotify,
  onNavigateAccount,
  onAddAccountForDevice,
  t,
}) {
  const baseId = useId()
  const [subTab, setSubTab] = useState(initialTab || 'overview')
  const [busy, setBusy] = useState(false)
  const [maintReason, setMaintReason] = useState('')
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  const [networkNote, setNetworkNote] = useState('')
  const [exitTag, setExitTag] = useState('')
  const [driverBackend, setDriverBackend] = useState('auto')
  const [transport, setTransport] = useState('usb')
  const [host, setHost] = useState('')
  const [wdaPort, setWdaPort] = useState('8100')
  const [mjpegPort, setMjpegPort] = useState('9100')
  const [diagnostics, setDiagnostics] = useState(null)
  const [events, setEvents] = useState([])
  const [loadingEvents, setLoadingEvents] = useState(false)
  const [detachTargetAccount, setDetachTargetAccount] = useState(null)
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [detachOnDelete, setDetachOnDelete] = useState(false)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)
  const diagGenRef = useRef(0)
  const autoDiagConsumedRef = useRef(false)

  useEffect(() => {
    if (!device) return
    diagGenRef.current += 1
    autoDiagConsumedRef.current = false
    setSubTab(initialTab || 'overview')
    setMaintReason(device.maintenanceReason || '')
    setName(device.name || '')
    setGroup(device.group && device.group !== 'default' ? device.group : '')
    setNetworkNote(device.networkNote || '')
    setExitTag(device.exitTag || '')
    setDriverBackend(device.driverBackend || 'auto')
    setTransport(device.transport || 'usb')
    setHost(device.host || '127.0.0.1')
    setWdaPort(String(device.wdaPort || 8100))
    setMjpegPort(String(device.mjpegPort || 9100))
    setDiagnostics(null)
    setEvents([])
    setLoadingEvents(false)
    setDeleteConfirmOpen(false)
    setDetachOnDelete(false)
    setDiscardConfirmOpen(false)
    return () => {
      diagGenRef.current += 1
    }
  }, [device?.id, open, initialTab])

  const loadDiagnosticsAndEvents = async (runCheck = false) => {
    if (!device?.id) return
    const gen = ++diagGenRef.current
    setLoadingEvents(true)
    try {
      if (runCheck) {
        const res = await api.diagnoseDevice(device.id)
        if (gen !== diagGenRef.current) return
        setDiagnostics(res)
        await onReload?.()
      }
      const evRes = await api.getDeviceEvents(device.id, { limit: 50 })
      if (gen !== diagGenRef.current) return
      setEvents(Array.isArray(evRes?.events) ? evRes.events : [])
    } catch (err) {
      if (gen !== diagGenRef.current) return
      onNotify?.(err?.message || String(err), true)
    } finally {
      if (gen === diagGenRef.current) setLoadingEvents(false)
    }
  }

  useEffect(() => {
    if (!open || !device?.id || subTab !== 'diagnostics') return
    const shouldRun = Boolean(autoDiagnose && !autoDiagConsumedRef.current)
    if (shouldRun) autoDiagConsumedRef.current = true
    void loadDiagnosticsAndEvents(shouldRun)
  }, [open, device?.id, subTab, autoDiagnose])

  const networkDirty = useMemo(() => {
    if (!device) return false
    const origGroup = device.group && device.group !== 'default' ? device.group : ''
    return (
      name !== (device.name || '') ||
      group !== origGroup ||
      networkNote !== (device.networkNote || '') ||
      exitTag !== (device.exitTag || '') ||
      driverBackend !== (device.driverBackend || 'auto') ||
      transport !== (device.transport || 'usb') ||
      host !== (device.host || '127.0.0.1') ||
      wdaPort !== String(device.wdaPort || 8100) ||
      mjpegPort !== String(device.mjpegPort || 9100)
    )
  }, [device, name, group, networkNote, exitTag, driverBackend, transport, host, wdaPort, mjpegPort])

  const consistency = useMemo(
    () => summarizeDeviceConsistency(device, accounts, devices),
    [device, accounts, devices],
  )

  const boundPlatforms = useMemo(() => {
    const seen = new Set()
    const list = []
    for (const acc of consistency.boundAccounts) {
      if (!acc?.platform || seen.has(acc.platform)) continue
      seen.add(acc.platform)
      list.push(acc.platform)
    }
    return list
  }, [consistency.boundAccounts])

  const exitTagPeerConflicts = useMemo(() => {
    const tag = String(exitTag || '').trim().toLowerCase()
    if (!tag || !device) return []
    return devices.filter(
      (peer) => peer && peer.id !== device.id && String(peer.exitTag || '').trim().toLowerCase() === tag,
    )
  }, [devices, device, exitTag])

  if (!device) return null

  const state = resolveDeviceDisplayState(device, t)
  const isNative = isNativeControlMode(device)
  const expiryHours = getProfileRemainingHours(device)
  const expiryText = formatProfileExpiryText(device, t)
  const showPorts = !(driverBackend === 'iphone_control' && transport === 'usb')

  const runAction = async (fn, { reload = true } = {}) => {
    setBusy(true)
    try {
      const res = await fn()
      if (reload) await onReload?.()
      if (subTab === 'diagnostics') {
        const evRes = await api.getDeviceEvents(device.id, { limit: 50 }).catch(() => null)
        if (evRes?.events) setEvents(evRes.events)
      }
      return res
    } catch (err) {
      onNotify?.(err?.message || String(err), true)
      return null
    } finally {
      setBusy(false)
    }
  }

  const handleRequestClose = () => {
    if (networkDirty) {
      setDiscardConfirmOpen(true)
      return
    }
    onClose?.()
  }

  const handleToggleMaintenance = async (nextEnabled) => {
    await runAction(() =>
      api.setDeviceMaintenance(device.id, {
        maintenance: nextEnabled,
        reason: nextEnabled ? maintReason.trim() || undefined : undefined,
      }),
    )
  }

  const handleSaveNetwork = async () => {
    const res = await runAction(() =>
      api.updateDevice(device.id, {
        name: name.trim() || device.model || 'iPhone',
        group: group.trim() || 'default',
        networkNote: networkNote.trim(),
        exitTag: exitTag.trim() || null,
        driverBackend,
        transport,
        host: transport === 'wifi' ? host.trim() : '127.0.0.1',
        wdaPort: Number(wdaPort) || 8100,
        mjpegPort: Number(mjpegPort) || 9100,
      }),
    )
    if (res?.ok) {
      setSubTab('overview')
    }
  }

  const handleCopyDiag = async () => {
    const payload = diagnostics?.redactedSnapshot || {
      device: {
        id: device.id,
        name: device.name,
        model: device.model,
        osVersion: device.osVersion,
        transport: device.transport,
        group: device.group || 'default',
        status: device.status,
        maintenance: Boolean(device.maintenance),
        exitTag: device.exitTag || null,
        wdaPort: device.wdaPort || 8100,
        mjpegPort: device.mjpegPort || 9100,
      },
      events,
    }
    const ok = await copyToClipboard(JSON.stringify(payload, null, 2))
    onNotify?.(ok ? t('deviceDiagCopiedOk') : t('deviceDiagCopyFail'), !ok)
  }

  const subTabItems = [
    { id: 'overview', label: t('deviceDrawerTabOverview') },
    { id: 'risk', label: t('deviceDrawerTabRisk') },
    { id: 'network', label: t('deviceDrawerTabNetwork') },
    { id: 'diagnostics', label: t('deviceDrawerTabDiagnostics') },
  ]

  return (
    <>
      <Drawer
        open={open}
        onClose={handleRequestClose}
        title={device.name || device.model || device.id}
        description={
          device.activeBackend === 'iphone_control' && device.transport === 'usb'
            ? `${device.model || 'iPhone'}${device.osVersion ? ` / iOS ${device.osVersion}` : ''} / ${t('deviceTransportUsb')} (${t('deviceDriverBackendIphoneControl')})`
            : `${device.model || 'iPhone'}${device.osVersion ? ` / iOS ${device.osVersion}` : ''} / ${formatEndpointSummary(device)}`
        }
        width="min(520px, 94vw)"
      >
        <div className="omnimux-social-device-drawer-body" data-device-inspector={device.id}>
          {/* Fixed Apple Hero Summary Strip */}
          <div className="omnimux-social-device-drawer-summary">
            <div className="omnimux-social-row">
              <span className="omnimux-social-device-drawer-phone" aria-hidden="true">
                <PhoneDeviceIcon size={18} />
              </span>
              <span className="omnimux-social-device-state" data-state={state.key}>
                {state.key === 'ready' ? (
                  <CheckCircleIcon size={13} />
                ) : state.key === 'in_use' ? (
                  <PulseActivityIcon size={13} />
                ) : state.key === 'needs_action' ? (
                  <AlertTriangleIcon size={13} />
                ) : state.key === 'maintenance' ? (
                  <MaintenanceWrenchIcon size={13} />
                ) : (
                  <OfflineSlashIcon size={13} />
                )}
                <span>{state.label}</span>
              </span>
              <span className="omnimux-social-muted-tag omnimux-social-device-meta-chip">
                {device.transport === 'wifi' ? <WifiIcon size={12} /> : <UsbIcon size={12} />}
                <span>{device.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')}</span>
              </span>
              {device.group && device.group !== 'default' && (
                <span className="omnimux-social-muted-tag omnimux-social-device-meta-chip">
                  <FolderTagIcon size={12} />
                  <span>{formatGroupLabel(device.group, t)}</span>
                </span>
              )}
              {typeof device.batteryLevel === 'number' && (
                <span className="omnimux-social-muted-tag omnimux-social-device-meta-chip">
                  <BatteryIcon size={12} level={device.batteryLevel} />
                  <span>{device.batteryLevel}%</span>
                </span>
              )}
            </div>
            <div className="omnimux-social-row">
              <Button
                variant="secondary"
                size="xs"
                leadingIcon={<ScreenMirrorIcon size={13} />}
                disabled={busy}
                onClick={() => onOpenScreen?.(device)}
              >
                {t('deviceOpenScreenBtn')}
              </Button>
              <IconButton
                variant="ghost"
                size="xs"
                disabled={busy}
                aria-label={t('deviceCheckHealthAction')}
                title={t('deviceCheckHealthAction')}
                onClick={() => runAction(() => api.getDeviceHealth(device.id))}
              >
                <IconRefreshOutline16 size={14} />
              </IconButton>
              <IconButton
                variant="ghost"
                size="xs"
                disabled={busy || !device.wdaReady || isNative}
                aria-label={isNative ? t('deviceNativeWakeUnsupported') : t('deviceScreenWake')}
                title={isNative ? t('deviceNativeWakeUnsupported') : t('deviceScreenWake')}
                onClick={() => runAction(() => api.deviceAction(device.id, { action: 'wake' }))}
              >
                <UnlockIcon size={14} />
              </IconButton>
              <IconButton
                variant="ghost"
                size="xs"
                disabled={busy || !device.wdaReady}
                aria-label={t('deviceScreenHome')}
                title={t('deviceScreenHome')}
                onClick={() => runAction(() => api.deviceAction(device.id, { action: 'home' }))}
              >
                <HomeButtonIcon size={14} />
              </IconButton>
            </div>
          </div>

          <Tabs items={subTabItems} activeId={subTab} onChange={setSubTab} />

          {/* Subtab 1: 概览控制 */}
          {subTab === 'overview' && (
            <div className="omnimux-social-drawer-section omnimux-social-device-drawer-panel">
              <div className="omnimux-social-device-driver-box" data-device-driver-summary="true">
                <div className="omnimux-social-field-label">{t('deviceDriverSectionTitle')}</div>
                <div className="omnimux-social-device-driver-rows">
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('deviceDriverCurrentLabel')}</span>
                    <span className="omnimux-social-kv-v">{formatControlModeLabel(device, t)}</span>
                  </div>
                  {device.instanceName && (
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('deviceDriverInstanceLabel')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-mono-inline">{device.instanceName}</span>
                    </div>
                  )}
                  {device.activeBackend === 'iphone_control' && !isNative && expiryText && (
                    <div className="omnimux-social-kv" data-device-profile-expiry-row="true">
                      <span className="omnimux-social-kv-k">{t('deviceDriverProfileExpiryLabel')}</span>
                      <span
                        className="omnimux-social-kv-v"
                        data-tone={expiryHours !== null ? 'warn' : undefined}
                      >
                        {expiryText}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="omnimux-social-device-subsection">
                <div className="omnimux-social-field-label">{t('deviceQuickLaunchTitle')}</div>
                {boundPlatforms.length > 0 ? (
                  <div className="omnimux-social-row omnimux-social-wrap-row">
                    {boundPlatforms.map((platId) => (
                      <Button
                        key={platId}
                        variant="outline"
                        size="xs"
                        disabled={busy}
                        onClick={() => runAction(() => api.launchDeviceApp(device.id, { platform: platId }))}
                      >
                        <PlatformBadge platform={platId} size={14} shape="rounded" />
                        <span>{resolvePlatformInfo(platId).label}</span>
                      </Button>
                    ))}
                  </div>
                ) : (
                  <div className="omnimux-social-list-row">
                    <span className="omnimux-social-subline">{t('deviceQuickLaunchEmpty')}</span>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => onAddAccountForDevice?.(device.id)}
                    >
                      {t('deviceBindNewAccountBtn')}
                    </Button>
                  </div>
                )}
              </div>

              <div className="omnimux-social-device-subsection">
                <div className="omnimux-social-field-label">{t('deviceLeaseSectionTitle')}</div>
                {device.lease ? (
                  <div className="omnimux-social-list-row">
                    <div className="omnimux-social-stack-tight">
                      <span className="omnimux-social-card-title">
                        {device.lease.purpose === 'publish' ? t('deviceLeasePublish') : t('deviceLeaseInteractive')}
                      </span>
                      <span className="omnimux-social-subline">{device.lease.accountId || '—'}</span>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={busy}
                      onClick={() => runAction(() => api.releaseDeviceLease(device.id, { accountId: device.lease.accountId }))}
                    >
                      {t('deviceReleaseLeaseBtn')}
                    </Button>
                  </div>
                ) : (
                  <div className="omnimux-social-subline">{t('deviceLeaseIdle')}</div>
                )}
              </div>

              <div className="omnimux-social-device-subsection">
                <div className="omnimux-social-list-row">
                  <div className="omnimux-social-stack-tight">
                    <span className="omnimux-social-field-label">
                      <MaintenanceWrenchIcon size={12} /> {t('deviceMaintenanceTitle')}
                    </span>
                    <span className="omnimux-social-subline">{t('deviceMaintenanceDesc')}</span>
                  </div>
                  <Button
                    variant="ghost"
                    size="xs"
                    staticScale
                    className="omnimux-social-switch"
                    role="switch"
                    aria-checked={Boolean(device.maintenance)}
                    aria-label={t('deviceMaintenanceTitle')}
                    data-device-maintenance-switch={device.id}
                    disabled={busy}
                    onClick={() => handleToggleMaintenance(!device.maintenance)}
                  >
                    <span className="omnimux-social-switch-thumb" />
                  </Button>
                </div>
                <div className="omnimux-social-row">
                  <div className="omnimux-social-grow">
                    <InputField
                      id={`${baseId}-maint-reason`}
                      value={maintReason}
                      placeholder={t('deviceMaintenanceReasonPlaceholder')}
                      disabled={busy}
                      onChange={(e) => setMaintReason(e.target.value)}
                    />
                  </div>
                  {device.maintenance && (
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={busy || maintReason.trim() === (device.maintenanceReason || '')}
                      onClick={() => handleToggleMaintenance(true)}
                    >
                      {t('deviceSaveReasonBtn')}
                    </Button>
                  )}
                </div>
              </div>

              <div className="omnimux-social-device-kv-grid">
                <div className="omnimux-social-kv">
                  <span className="omnimux-social-kv-k">{t('deviceColBattery')}</span>
                  <span className="omnimux-social-kv-v">
                    {typeof device.batteryLevel === 'number' ? `${device.batteryLevel}%` : '—'}
                  </span>
                </div>
                <div className="omnimux-social-kv">
                  <span className="omnimux-social-kv-k">{t('deviceLastCheckedLabel')}</span>
                  <span className="omnimux-social-kv-v">
                    {device.lastCheckedAt ? device.lastCheckedAt.slice(11, 19) : '—'}
                  </span>
                </div>
                <div className="omnimux-social-kv">
                  <span className="omnimux-social-kv-k">{t('deviceLastDiagnosedLabel')}</span>
                  <span className="omnimux-social-kv-v">
                    {device.lastDiagnosedAt ? device.lastDiagnosedAt.slice(11, 19) : '—'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Subtab 2: 账号风控 */}
          {subTab === 'risk' && (
            <div className="omnimux-social-drawer-section omnimux-social-device-drawer-panel">
              {consistency.samePlatformConflicts.length > 0 && (
                <div className="omnimux-social-notice" data-tone="warn" role="alert">
                  <span>
                    {t('deviceSamePlatformRiskWarn').replace(
                      '{platforms}',
                      consistency.samePlatformConflicts.map((c) => `${resolvePlatformInfo(c.platform).label}(${c.count})`).join(', '),
                    )}
                  </span>
                </div>
              )}
              {consistency.exitTagCollisions.length > 0 && (
                <div className="omnimux-social-notice" data-tone="info">
                  <span>
                    {t('deviceExitTagRiskWarn')
                      .replace('{tag}', device.exitTag || '')
                      .replace('{n}', String(consistency.exitTagCollisions.length))}
                  </span>
                </div>
              )}

              <div className="omnimux-social-list-row">
                <span className="omnimux-social-field-label">
                  {t('deviceBoundAccountsListTitle')} ({consistency.boundAccounts.length})
                </span>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => onAddAccountForDevice?.(device.id)}
                >
                  {t('deviceBindNewAccountBtn')}
                </Button>
              </div>

              {consistency.boundAccounts.length === 0 ? (
                <div className="omnimux-social-inline-empty">{t('deviceBoundAccountsEmpty')}</div>
              ) : (
                <div className="omnimux-social-device-bound-list">
                  {consistency.boundAccounts.map((acc) => (
                    <div key={acc.id} className="omnimux-social-device-bound-row">
                      <div className="omnimux-social-row">
                        <PlatformBadge platform={acc.platform} size={18} shape="rounded" />
                        <div className="omnimux-social-stack-tight">
                          <span className="omnimux-social-card-title">{acc.handle}</span>
                          <span className="omnimux-social-subline">
                            {resolvePlatformInfo(acc.platform).label}
                            {acc.agent_usable === false ? ` / ${t('agentUsableOff')}` : ''}
                          </span>
                        </div>
                      </div>
                      <div className="omnimux-social-row">
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => onNavigateAccount?.(acc.id)}
                        >
                          {t('deviceJumpToAccountBtn')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => setDetachTargetAccount(acc)}
                        >
                          {t('deviceDetachAccountBtn')}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Subtab 3: 配置网络 */}
          {subTab === 'network' && (
            <div className="omnimux-social-drawer-section omnimux-social-device-drawer-panel">
              <div className="omnimux-social-device-grid-2">
                <div className="omnimux-social-field-group">
                  <label className="omnimux-social-field-label" htmlFor={`${baseId}-name`}>{t('deviceNameLabel')}</label>
                  <InputField
                    id={`${baseId}-name`}
                    value={name}
                    placeholder={t('deviceNamePlaceholder')}
                    disabled={busy}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="omnimux-social-field-group">
                  <label className="omnimux-social-field-label" htmlFor={`${baseId}-group`}>{t('deviceGroupLabel')}</label>
                  <InputField
                    id={`${baseId}-group`}
                    value={group}
                    placeholder={t('deviceGroupPlaceholder')}
                    disabled={busy}
                    onChange={(e) => setGroup(e.target.value)}
                  />
                </div>
              </div>

              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-net`}>{t('deviceNetworkNoteLabel')}</label>
                <InputField
                  id={`${baseId}-net`}
                  value={networkNote}
                  placeholder={t('deviceNetworkNotePlaceholder')}
                  disabled={busy}
                  onChange={(e) => setNetworkNote(e.target.value)}
                />
              </div>

              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-exit`}>{t('deviceExitTagLabel')}</label>
                <InputField
                  id={`${baseId}-exit`}
                  value={exitTag}
                  placeholder={t('deviceExitTagPlaceholder')}
                  disabled={busy}
                  onChange={(e) => setExitTag(e.target.value)}
                />
                {exitTagPeerConflicts.length > 0 && (
                  <span className="omnimux-social-field-hint" data-tone="warn">
                    {t('deviceExitTagInputConflict').replace('{n}', String(exitTagPeerConflicts.length))}
                  </span>
                )}
              </div>

              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-backend`}>{t('deviceDriverModeLabel')}</label>
                <div data-device-config-backend="true">
                  <DropdownSelect
                    id={`${baseId}-backend`}
                    value={driverBackend}
                    options={[
                      { value: 'auto', label: t('deviceDriverBackendAuto') },
                      { value: 'iphone_control', label: t('deviceDriverBackendIphoneControl') },
                      { value: 'wda_direct', label: t('deviceDriverBackendWdaDirect') },
                    ]}
                    disabled={busy}
                    onChange={setDriverBackend}
                    aria-label={t('deviceDriverModeLabel')}
                  />
                </div>
              </div>

              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-transport`}>{t('deviceColTransport')}</label>
                <DropdownSelect
                  id={`${baseId}-transport`}
                  value={transport}
                  options={[
                    { value: 'usb', label: t('deviceTransportUsb') },
                    { value: 'wifi', label: t('deviceTransportWifi') },
                  ]}
                  disabled={busy}
                  onChange={setTransport}
                  aria-label={t('deviceColTransport')}
                />
              </div>

              {showPorts ? (
                <div className="omnimux-social-device-grid-3">
                  {transport === 'wifi' && (
                    <div className="omnimux-social-field-group">
                      <label className="omnimux-social-field-label" htmlFor={`${baseId}-host`}>{t('deviceHostLabel')}</label>
                      <InputField
                        id={`${baseId}-host`}
                        value={host}
                        placeholder={t('deviceHostPlaceholder')}
                        disabled={busy}
                        onChange={(e) => setHost(e.target.value)}
                      />
                    </div>
                  )}
                  <div className="omnimux-social-field-group">
                    <label className="omnimux-social-field-label" htmlFor={`${baseId}-wda`}>{t('deviceWdaPortLabel')}</label>
                    <InputField
                      id={`${baseId}-wda`}
                      type="number"
                      value={wdaPort}
                      disabled={busy}
                      onChange={(e) => setWdaPort(e.target.value)}
                    />
                  </div>
                  <div className="omnimux-social-field-group">
                    <label className="omnimux-social-field-label" htmlFor={`${baseId}-mjpeg`}>{t('deviceMjpegPortLabel')}</label>
                    <InputField
                      id={`${baseId}-mjpeg`}
                      type="number"
                      value={mjpegPort}
                      disabled={busy}
                      onChange={(e) => setMjpegPort(e.target.value)}
                    />
                  </div>
                </div>
              ) : (
                <div className="omnimux-social-notice" data-tone="info" data-device-usb-managed-notice="true">
                  <span>{t('deviceDriverUsbManagedNotice')}</span>
                </div>
              )}

              <div className="omnimux-social-notice" data-tone="info">
                <span>{t('deviceNoProxyNote')}</span>
              </div>

              <div className="omnimux-social-row">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy || !networkDirty}
                  onClick={handleSaveNetwork}
                >
                  {t('save')}
                </Button>
                {networkDirty && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setName(device.name || '')
                      setGroup(device.group && device.group !== 'default' ? device.group : '')
                      setNetworkNote(device.networkNote || '')
                      setExitTag(device.exitTag || '')
                      setDriverBackend(device.driverBackend || 'auto')
                      setTransport(device.transport || 'usb')
                      setHost(device.host || '127.0.0.1')
                      setWdaPort(String(device.wdaPort || 8100))
                      setMjpegPort(String(device.mjpegPort || 9100))
                    }}
                  >
                    {t('deviceResetConfigBtn')}
                  </Button>
                )}
              </div>

              <div className="omnimux-social-device-danger-zone">
                <div className="omnimux-social-stack-tight">
                  <span className="omnimux-social-card-title">{t('deviceDeleteConfirmTitle')}</span>
                  <span className="omnimux-social-subline">{t('deviceDeleteConfirmDesc')}</span>
                </div>
                <Button
                  variant="danger"
                  size="xs"
                  disabled={busy}
                  data-device-drawer-delete={device.id}
                  onClick={() => {
                    setDetachOnDelete(false)
                    setDeleteConfirmOpen(true)
                  }}
                >
                  {t('deviceDeleteAction')}
                </Button>
              </div>
            </div>
          )}

          {/* Subtab 4: 诊断日志 */}
          {subTab === 'diagnostics' && (
            <div className="omnimux-social-drawer-section omnimux-social-device-drawer-panel">
              <div className="omnimux-social-row">
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={busy || loadingEvents}
                  data-device-run-diagnose={device.id}
                  onClick={() => loadDiagnosticsAndEvents(true)}
                >
                  <StethoscopeIcon size={13} />
                  <span>{t('deviceRunDiagnoseBtn')}</span>
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={busy}
                  data-device-copy-diag={device.id}
                  onClick={handleCopyDiag}
                >
                  {t('deviceCopyDiagBtn')}
                </Button>
              </div>

              {diagnostics?.problem && (
                <div className="omnimux-social-banner" data-tone="warn" role="alert">
                  <div className="omnimux-social-banner-copy">
                    <div className="omnimux-social-banner-title">{diagnostics.problem.summary}</div>
                    <div className="omnimux-social-banner-desc">{diagnostics.problem.remediation}</div>
                  </div>
                </div>
              )}

              {Array.isArray(diagnostics?.steps) ? (
                <div className="omnimux-social-device-diag-steps">
                  {diagnostics.steps.map((step, idx) => {
                    const meta = DIAG_STEP_BADGE[step.status] || DIAG_STEP_BADGE.skip
                    return (
                      <div key={step.id} className="omnimux-social-device-diag-step" data-diag-step={step.id}>
                        <div className="omnimux-social-list-row">
                          <span className="omnimux-social-card-title">{idx + 1}. {step.label}</span>
                          <Badge variant={meta.variant} size="sm">
                            {t(meta.key)}
                          </Badge>
                        </div>
                        <div className="omnimux-social-subline">{step.detail}</div>
                        {step.remediation && (
                          <div className="omnimux-social-device-remediation">{step.remediation}</div>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="omnimux-social-inline-empty">{t('deviceDiagPrompt')}</div>
              )}

              {diagnostics?.doctorSnippet && (
                <details className="omnimux-social-disclosure" data-device-doctor-output="true">
                  <summary>{t('deviceDoctorOutputTitle')}</summary>
                  <div className="omnimux-social-disclosure-body">
                    <pre className="omnimux-social-device-doctor-pre">{diagnostics.doctorSnippet}</pre>
                  </div>
                </details>
              )}

              <div className="omnimux-social-device-subsection">
                <div className="omnimux-social-field-label">{t('deviceEventsLogTitle')}</div>
                {loadingEvents ? (
                  <div className="omnimux-social-subline">{t('deviceEventsLoading')}</div>
                ) : events.length === 0 ? (
                  <div className="omnimux-social-subline">{t('deviceEventsLogEmpty')}</div>
                ) : (
                  <div className="omnimux-social-device-event-list">
                    {events.map((ev) => (
                      <div key={ev.id} className="omnimux-social-device-event-row">
                        <div className="omnimux-social-row">
                          <span className="omnimux-social-mono-inline">{String(ev.timestamp || '').slice(11, 19)}</span>
                          <Badge variant={ev.level === 'warn' ? 'warning' : ev.level === 'error' ? 'error' : 'neutral'} size="sm">
                            {ev.caller === 'agent' ? 'Agent' : 'UI'}
                          </Badge>
                        </div>
                        <div className="omnimux-social-device-event-msg">{ev.message}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </Drawer>

      <ConfirmModal
        open={Boolean(detachTargetAccount)}
        onClose={() => setDetachTargetAccount(null)}
        title={t('deviceDetachConfirmTitle')}
        message={t('deviceDetachConfirmDesc').replace('{handle}', detachTargetAccount?.handle || '')}
        confirmLabel={t('deviceDetachAccountBtn')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        onConfirm={async () => {
          const target = detachTargetAccount
          setDetachTargetAccount(null)
          if (!target) return
          await runAction(() => api.updateAccount(target.id, { deviceId: null }))
        }}
      />

      <ConfirmModal
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        title={t('deviceDeleteConfirmTitle')}
        confirmLabel={t('deviceDeleteAction')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        onConfirm={async () => {
          const detachAccounts = detachOnDelete
          setDeleteConfirmOpen(false)
          const res = await runAction(() => api.deleteDevice(device.id, true, { detachAccounts }))
          if (res?.ok) onClose?.()
        }}
      >
        <div className="omnimux-social-kv-list">
          <p className="omnimux-social-subline">{t('deviceDeleteConfirmDesc')}</p>
          {consistency.boundAccounts.length > 0 && (
            <div className="omnimux-social-list-row omnimux-social-confirm-extra">
              <span className="omnimux-social-subline">
                {t('deviceDeleteDetachLabel').replace('{n}', String(consistency.boundAccounts.length))}
              </span>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-switch"
                role="switch"
                aria-checked={detachOnDelete}
                aria-label={t('deviceDeleteDetachLabel').replace('{n}', String(consistency.boundAccounts.length))}
                data-device-detach-switch={device.id}
                onClick={() => setDetachOnDelete((v) => !v)}
              >
                <span className="omnimux-social-switch-thumb" />
              </Button>
            </div>
          )}
        </div>
      </ConfirmModal>

      <ConfirmModal
        open={discardConfirmOpen}
        onClose={() => setDiscardConfirmOpen(false)}
        title={t('deviceDiscardTitle')}
        message={t('deviceDiscardDesc')}
        confirmLabel={t('deviceDiscardConfirmBtn')}
        cancelLabel={t('deviceDiscardKeepBtn')}
        confirmVariant="danger"
        onConfirm={() => {
          setDiscardConfirmOpen(false)
          onClose?.()
        }}
      />
    </>
  )
}
