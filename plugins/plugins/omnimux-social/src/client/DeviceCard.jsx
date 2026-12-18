import { Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button, IconButton, IconEllipsisOutline16 } from 'dsh-ui-kit'
import { useRef, useState } from 'react'
import { SelectionCheckbox } from './AccountCard.jsx'
import {
  formatEndpointSummary,
  getBoundAccountsForDevice,
  resolveDeviceDisplayState,
} from './device-view-model.js'
import {
  AlertTriangleIcon,
  BatteryIcon,
  CheckCircleIcon,
  GlobePinIcon,
  InfoCircleIcon,
  MaintenanceWrenchIcon,
  OfflineSlashIcon,
  PulseActivityIcon,
  ScreenMirrorIcon,
  UsbIcon,
  WifiIcon,
} from './icons.jsx'
import { PlatformBadge } from './platforms.js'

function renderStateGlyph(stateKey, size = 12) {
  switch (stateKey) {
    case 'ready':
      return <CheckCircleIcon size={size} />
    case 'in_use':
      return <PulseActivityIcon size={size} />
    case 'needs_action':
      return <AlertTriangleIcon size={size} />
    case 'maintenance':
      return <MaintenanceWrenchIcon size={size} />
    default:
      return <OfflineSlashIcon size={size} />
  }
}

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
  const displayName = device.name || device.model || device.id
  const isWifi = device.transport === 'wifi'
  const endpoint = formatEndpointSummary(device)
  const netInfo = device.networkNote || device.exitTag || ''
  const hasAlertStrip =
    state.key === 'maintenance' || state.key === 'needs_action' || state.key === 'in_use'

  const alertText = state.key === 'maintenance'
    ? (device.maintenanceReason || t('deviceMaintenanceBannerDefault'))
    : state.key === 'in_use'
      ? `${t('deviceBusyWith')}${state.reasonText || ''}`
      : (state.reasonText || state.label)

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
      data-device-state={state.key}
      data-selected={selected ? 'true' : undefined}
      data-selecting={selecting ? 'true' : undefined}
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
      {/* Phone-First Hardware Stage: click bezel to launch Screen Mirroring */}
      <div className="omnimux-social-phone-stage">
        {onToggleSelect && (
          <div className="omnimux-social-phone-corner-left" onClick={(e) => e.stopPropagation()}>
            <SelectionCheckbox
              checked={selected}
              label={`${t('deviceSelectItem')} ${displayName}`}
              dataProps={{ 'data-device-check': device.id }}
              onToggle={(shiftKey) => onToggleSelect(device, shiftKey)}
            />
          </div>
        )}

        <div className="omnimux-social-phone-corner-right" onClick={(e) => e.stopPropagation()}>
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

        <Button
          variant="ghost"
          staticScale
          className="omnimux-social-phone-stage-btn"
          disabled={busy}
          data-device-screen-btn={device.id}
          aria-label={`${t('deviceOpenScreenBtn')} ${displayName}`}
          title={t('deviceOpenScreenBtn')}
          onClick={(e) => {
            e.stopPropagation()
            onOpenScreen?.(device)
          }}
        >
          <span className="omnimux-social-phone-bezel" data-state={state.key}>
            <span className="omnimux-social-phone-island" aria-hidden="true" />
            <span className="omnimux-social-phone-screen">
              {state.key === 'maintenance' ? (
                <MaintenanceWrenchIcon size={20} />
              ) : state.key === 'needs_action' ? (
                <AlertTriangleIcon size={20} />
              ) : boundAccounts.length > 0 ? (
                <span
                  className="omnimux-social-phone-app-grid"
                  data-count={Math.min(boundAccounts.length, 4)}
                >
                  {boundAccounts.slice(0, 4).map((acc) => (
                    <PlatformBadge
                      key={acc.id}
                      platform={acc.platform}
                      size={boundAccounts.length === 1 ? 26 : 18}
                      shape="rounded"
                      showTitle
                    />
                  ))}
                </span>
              ) : state.key === 'offline' ? (
                <OfflineSlashIcon size={18} />
              ) : (
                <ScreenMirrorIcon size={20} />
              )}
            </span>
            <span className="omnimux-social-phone-home-bar" aria-hidden="true" />
          </span>
          <span className="omnimux-social-phone-mirror-cue" aria-hidden="true">
            <ScreenMirrorIcon size={12} />
          </span>
        </Button>
      </div>

      {/* Minimal Borderless Card Footer */}
      <div className="omnimux-social-device-card-foot">
        <div className="omnimux-social-device-foot-head">
          <span className="omnimux-social-card-title omnimux-social-truncate" title={displayName}>
            {displayName}
          </span>
          <div className="omnimux-social-device-foot-actions" onClick={(e) => e.stopPropagation()}>
            <IconButton
              variant="ghost"
              size="xs"
              disabled={busy}
              data-device-inspect-btn={device.id}
              aria-label={t('inspectAction')}
              title={t('inspectAction')}
              onClick={() => onInspect?.(device)}
            >
              <InfoCircleIcon size={14} />
            </IconButton>
          </div>
        </div>

        <div className="omnimux-social-device-foot-meta">
          <span className="omnimux-social-device-state" data-state={state.key}>
            {renderStateGlyph(state.key, 12)}
            <span>{state.label}</span>
          </span>

          <div className="omnimux-social-device-meta-icons" onClick={(e) => e.stopPropagation()}>
            <Tooltip label={`${isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')} ${endpoint}`} side="top" delayMs={240}>
              <span
                className="omnimux-social-device-meta-icon"
                aria-label={`${isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')} ${endpoint}`}
              >
                {isWifi ? <WifiIcon size={13} /> : <UsbIcon size={13} />}
              </span>
            </Tooltip>

            {typeof device.batteryLevel === 'number' && (
              <Tooltip label={`${t('deviceColBattery')} ${device.batteryLevel}%`} side="top" delayMs={240}>
                <span className="omnimux-social-device-meta-chip">
                  <BatteryIcon size={13} level={device.batteryLevel} />
                  <span>{device.batteryLevel}%</span>
                </span>
              </Tooltip>
            )}

            {netInfo && (
              <Tooltip label={netInfo} side="top" delayMs={240}>
                <span className="omnimux-social-device-meta-icon" aria-label={netInfo}>
                  <GlobePinIcon size={13} />
                </span>
              </Tooltip>
            )}
          </div>
        </div>

        {hasAlertStrip && (
          <div
            className="omnimux-social-device-hint-line"
            data-tone={state.key === 'in_use' ? 'info' : 'warn'}
            title={alertText}
          >
            <span className="omnimux-social-truncate">{alertText}</span>
          </div>
        )}
      </div>
    </article>
  )
}
