import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { DataTable, IconButton } from 'dsh-ui-kit'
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
  InfoCircleIcon,
  MaintenanceWrenchIcon,
  OfflineSlashIcon,
  PhoneDeviceIcon,
  PulseActivityIcon,
  ScreenMirrorIcon,
  UsbIcon,
  WifiIcon,
} from './icons.jsx'
import { formatGroupLabel, PlatformBadge } from './platforms.js'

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

export function DeviceTable({
  devices = [],
  accounts = [],
  selectedIds = [],
  isDeviceBusy,
  loading = false,
  emptyContent = null,
  t,
  onToggleSelect,
  onToggleSelectAll,
  onInspect,
  onOpenScreen,
}) {
  const selectedSet = new Set(selectedIds)
  const visibleIds = devices.map((d) => d.id)
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedSet.has(id))
  const someSelected = !allSelected && visibleIds.some((id) => selectedSet.has(id))

  const columns = [
    {
      id: 'device',
      header: onToggleSelectAll ? (
        <div className="omnimux-social-table-acc-head">
          <SelectionCheckbox
            checked={allSelected ? true : someSelected ? 'mixed' : false}
            label={t('deviceSelectAll')}
            dataProps={{ 'data-device-select-all': 'table' }}
            onToggle={() => onToggleSelectAll(!allSelected)}
          />
          <span>{t('deviceColName')}</span>
        </div>
      ) : (
        t('deviceColName')
      ),
      cell: ({ row }) => {
        const isSel = selectedSet.has(row.id)
        const displayName = row.name || row.model || row.id
        const hwMeta = [row.model || 'iPhone', row.osVersion ? `iOS ${row.osVersion}` : null].filter(Boolean).join(' / ')
        return (
          <div className="omnimux-social-table-acc-cell" title={`${displayName} (${hwMeta})`}>
            {onToggleSelect && (
              <SelectionCheckbox
                checked={isSel}
                label={`${t('deviceSelectItem')} ${displayName}`}
                dataProps={{ 'data-device-check': row.id }}
                onToggle={(shiftKey) => onToggleSelect(row, shiftKey)}
              />
            )}
            <PhoneDeviceIcon size={15} />
            <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md">
              {displayName}
            </span>
          </div>
        )
      },
    },
    {
      id: 'status',
      header: t('colStatus'),
      cell: ({ row }) => {
        const state = resolveDeviceDisplayState(row, t)
        return (
          <span className="omnimux-social-device-state omnimux-social-table-nowrap" data-state={state.key}>
            {renderStateGlyph(state.key, 12)}
            <span>{state.label}</span>
          </span>
        )
      },
    },
    {
      id: 'transport',
      header: t('deviceColTransport'),
      cell: ({ row }) => {
        const isWifi = row.transport === 'wifi'
        const endpoint = formatEndpointSummary(row)
        const transportLabel = isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')
        return (
          <Tooltip label={`${transportLabel} ${endpoint}`} side="top" delayMs={240}>
            <span className="omnimux-social-table-inline-row omnimux-social-table-nowrap">
              {isWifi ? <WifiIcon size={13} /> : <UsbIcon size={13} />}
              <span>{transportLabel}</span>
            </span>
          </Tooltip>
        )
      },
    },
    {
      id: 'group',
      header: t('deviceColGroup'),
      cell: ({ row }) => {
        if (!row.group || row.group === 'default') {
          return <span className="omnimux-social-subline">—</span>
        }
        const label = formatGroupLabel(row.group, t)
        return (
          <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-sm" title={label}>
            {label}
          </span>
        )
      },
    },
    {
      id: 'accounts',
      header: t('deviceColAccounts'),
      cell: ({ row }) => {
        const bound = getBoundAccountsForDevice(row.id, accounts)
        if (bound.length === 0) {
          return <span className="omnimux-social-subline">—</span>
        }
        return (
          <span className="omnimux-social-table-inline-row omnimux-social-table-nowrap">
            {bound.slice(0, 3).map((acc) => (
              <PlatformBadge key={acc.id} platform={acc.platform} size={15} shape="rounded" showTitle />
            ))}
            <span>{bound.length}</span>
          </span>
        )
      },
    },
    {
      id: 'battery',
      header: t('deviceColBattery'),
      cell: ({ row }) => (
        typeof row.batteryLevel === 'number' ? (
          <span className="omnimux-social-table-inline-row omnimux-social-table-nowrap">
            <BatteryIcon size={13} level={row.batteryLevel} />
            <span>{row.batteryLevel}%</span>
          </span>
        ) : (
          <span className="omnimux-social-subline">—</span>
        )
      ),
    },
    {
      id: 'actions',
      header: t('colActions'),
      align: 'right',
      cell: ({ row }) => (
        <div className="omnimux-social-table-actions omnimux-social-table-nowrap" onClick={(e) => e.stopPropagation()}>
          <IconButton
            variant="ghost"
            size="xs"
            disabled={isDeviceBusy?.(row.id)}
            data-device-screen-btn={row.id}
            aria-label={t('deviceOpenScreenBtn')}
            title={t('deviceOpenScreenBtn')}
            onClick={() => onOpenScreen?.(row)}
          >
            <ScreenMirrorIcon size={14} />
          </IconButton>
          <IconButton
            variant="ghost"
            size="xs"
            data-device-inspect-btn={row.id}
            aria-label={t('inspectAction')}
            title={t('inspectAction')}
            onClick={() => onInspect?.(row)}
          >
            <InfoCircleIcon size={14} />
          </IconButton>
        </div>
      ),
    },
  ]

  return (
    <div className="omnimux-social-table-singleline omnimux-social-device-table-wrap">
      <DataTable
        columns={columns}
        data={devices}
        rowKey={(row) => row.id}
        loading={loading}
        emptyContent={emptyContent}
        onRowClick={(row) => onInspect?.(row)}
      />
    </div>
  )
}
