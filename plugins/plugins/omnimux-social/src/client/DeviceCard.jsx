import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import { Badge, Button, IconButton, IconEllipsisOutline16 } from 'dsh-ui-kit'
import { useRef, useState } from 'react'
import { SelectionCheckbox } from './AccountCard.jsx'
import { formatEndpointSummary, getBoundAccountsForDevice, resolveDeviceDisplayState } from './device-view-model.js'
import {
  BatteryIcon,
  FolderTagIcon,
  GlobePinIcon,
  MaintenanceWrenchIcon,
  PhoneDeviceIcon,
  UsbIcon,
  WifiIcon,
} from './icons.jsx'
import { formatGroupLabel, PlatformBadge } from './platforms.js'

export function DeviceCard({
  device,
  accounts = [],
  selected = false,
  selecting = false,
  busy = false,
  t,
  onToggleSelect,
  onInspect,
  onOpenScreen,
  onHealthCheck,
  onDiagnose,
  onToggleMaintenance,
  onDisconnect,
  onDelete,
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const triggerRef = useRef(null)

  const state = resolveDeviceDisplayState(device, t)
  const boundAccounts = getBoundAccountsForDevice(device.id, accounts)
  const displayGroup = formatGroupLabel(device.group, t)
  const isWifi = device.transport === 'wifi'
  const endpoint = formatEndpointSummary(device)
  const hasAlertStrip =
    state.key === 'maintenance' || state.key === 'needs_action' || state.key === 'in_use'

  const menuItems = [
    { id: 'screen', label: t('deviceOpenScreenBtn') },
    { id: 'health', label: t('deviceCheckHealthAction') },
    { id: 'diagnose', label: t('deviceRunDiagnoseBtn') },
    {
      id: 'maintenance',
      label: device.maintenance ? t('deviceExitMaintenanceBtn') : t('deviceEnterMaintenanceBtn'),
    },
    ...(device.transport === 'usb' || device.status === 'ready'
      ? [{ id: 'disconnect', label: t('deviceDisconnectAction') }]
      : []),
    { id: 'delete', label: t('deviceDeleteAction'), danger: true },
  ]

  const handleMenuSelect = (itemId) => {
    setMenuOpen(false)
    switch (itemId) {
      case 'screen':
        onOpenScreen?.(device)
        break
      case 'health':
        onHealthCheck?.(device)
        break
      case 'diagnose':
        onDiagnose?.(device)
        break
      case 'maintenance':
        onToggleMaintenance?.(device)
        break
      case 'disconnect':
        onDisconnect?.(device)
        break
      case 'delete':
        onDelete?.(device)
        break
      default:
        break
    }
  }

  return (
    <article
      className="omnimux-social-card omnimux-social-card-interactive omnimux-social-device-card"
      data-device-card={device.id}
      data-selected={selected ? 'true' : undefined}
      data-maintenance={device.maintenance ? 'true' : undefined}
      data-menu-open={menuOpen ? 'true' : undefined}
      onClick={(e) => {
        if ((e.metaKey || e.ctrlKey || e.shiftKey) && onToggleSelect) {
          onToggleSelect(device, Boolean(e.shiftKey))
          return
        }
        onInspect?.(device)
      }}
    >
      {/* Row 1: Lead Checkbox + Name/Model + Unique Status + Menu */}
      <div className="omnimux-social-card-head">
        <div className="omnimux-social-device-card-lead">
          {onToggleSelect && (
            <div
              className="omnimux-social-acc-lead"
              data-selectable="true"
              data-selecting={selecting ? 'true' : undefined}
              onClick={(e) => e.stopPropagation()}
            >
              <span className="omnimux-social-acc-lead-glyph" aria-hidden="true">
                <span className="omnimux-social-device-icon-box">
                  <PhoneDeviceIcon size={16} />
                </span>
              </span>
              <span className="omnimux-social-acc-lead-check">
                <SelectionCheckbox
                  checked={selected}
                  label={`${t('deviceSelectItem')} ${device.name || device.id}`}
                  dataProps={{ 'data-device-check': device.id }}
                  onToggle={(shiftKey) => onToggleSelect(device, shiftKey)}
                />
              </span>
            </div>
          )}
          <div className="omnimux-social-device-info">
            <div className="omnimux-social-device-title-row">
              <span className="omnimux-social-card-title" title={device.name || device.model || device.id}>
                {device.name || device.model || device.id}
              </span>
              <span
                className="omnimux-social-muted-tag omnimux-social-device-transport-tag"
                title={isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')}
              >
                {isWifi ? <WifiIcon size={11} /> : <UsbIcon size={11} />}
                <span>{isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')}</span>
              </span>
            </div>
            <div className="omnimux-social-subline omnimux-social-device-hw-line">
              <span>{device.model || 'iPhone'}</span>
              {device.osVersion && (
                <>
                  <span>/</span>
                  <span>iOS {device.osVersion}</span>
                </>
              )}
              <span>/</span>
              <span className="omnimux-social-mono-inline">{endpoint}</span>
            </div>
          </div>
        </div>

        <div className="omnimux-social-device-card-right" onClick={(e) => e.stopPropagation()}>
          <Badge variant={state.badgeVariant} size="sm">
            {state.label}
          </Badge>
          <Menu
            open={menuOpen}
            portal
            dense
            align="end"
            anchorRef={triggerRef}
            returnFocus={() => triggerRef.current}
            items={menuItems}
            onSelect={handleMenuSelect}
            onClose={() => setMenuOpen(false)}
            anchor={
              <IconButton
                ref={triggerRef}
                variant="ghost"
                size="xs"
                aria-label={t('deviceMoreActions')}
                aria-expanded={menuOpen}
                data-device-menu-trigger={device.id}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <IconEllipsisOutline16 size={15} />
              </IconButton>
            }
          />
        </div>
      </div>

      {/* Row 2: Compact Group, Network/Exit, Battery & Bound Accounts */}
      <div className="omnimux-social-device-meta-grid">
        <div className="omnimux-social-device-meta-item" title={displayGroup}>
          <FolderTagIcon size={12} />
          <span className="omnimux-social-truncate">{displayGroup}</span>
        </div>
        <div
          className="omnimux-social-device-meta-item"
          title={device.networkNote || device.exitTag || t('deviceNoNetNote')}
        >
          <GlobePinIcon size={12} />
          <span className="omnimux-social-truncate">
            {device.networkNote || device.exitTag || t('deviceNoNetNote')}
          </span>
        </div>
        <div className="omnimux-social-device-meta-item">
          <BatteryIcon size={12} />
          <span>{typeof device.batteryLevel === 'number' ? `${device.batteryLevel}%` : '—'}</span>
        </div>
        <div className="omnimux-social-device-meta-item omnimux-social-device-accounts-pill">
          {boundAccounts.length > 0 ? (
            <span className="omnimux-social-device-plat-stack">
              {boundAccounts.slice(0, 3).map((acc) => (
                <PlatformBadge key={acc.id} platform={acc.platform} size={15} shape="rounded" showTitle />
              ))}
              <span className="omnimux-social-device-acct-count">
                {boundAccounts.length}
                {t('deviceBoundUnit')}
              </span>
            </span>
          ) : (
            <span>0 {t('deviceBoundUnit')}</span>
          )}
        </div>
      </div>

      {/* Row 3: Conditional Alert Strip Only When Needed */}
      {hasAlertStrip && (
        <div
          className="omnimux-social-device-alert-strip"
          data-tone={state.key === 'in_use' ? 'info' : 'warn'}
        >
          {state.key === 'maintenance' && <MaintenanceWrenchIcon size={12} />}
          <span className="omnimux-social-truncate">
            {state.key === 'maintenance'
              ? (device.maintenanceReason || t('deviceMaintenanceBannerDefault'))
              : state.key === 'in_use'
                ? `${t('deviceBusyWith')}${state.reasonText || ''}`
                : (state.reasonText || state.label)}
          </span>
        </div>
      )}

      {/* Row 4: Primary/Secondary Footer Actions */}
      <div className="omnimux-social-toolbar-row" onClick={(e) => e.stopPropagation()}>
        <Button
          variant="secondary"
          size="xs"
          disabled={busy}
          data-device-screen-btn={device.id}
          onClick={() => onOpenScreen?.(device)}
        >
          {t('deviceOpenScreenBtn')}
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={busy}
          data-device-inspect-btn={device.id}
          onClick={() => onInspect?.(device)}
        >
          {t('inspectAction')}
        </Button>
      </div>
    </article>
  )
}
