import { Badge, Button, DataTable } from 'dsh-ui-kit'
import { SelectionCheckbox } from './AccountCard.jsx'
import {
  formatEndpointSummary,
  getBoundAccountsForDevice,
  resolveDeviceDisplayState,
} from './device-view-model.js'
import { PhoneDeviceIcon, UsbIcon, WifiIcon } from './icons.jsx'
import { formatGroupLabel, PlatformBadge } from './platforms.js'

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
          <div className="omnimux-social-table-acc-cell">
            {onToggleSelect && (
              <SelectionCheckbox
                checked={isSel}
                label={`${t('deviceSelectItem')} ${displayName}`}
                dataProps={{ 'data-device-check': row.id }}
                onToggle={(shiftKey) => onToggleSelect(row, shiftKey)}
              />
            )}
            <PhoneDeviceIcon size={14} />
            <div className="omnimux-social-table-name-wrap">
              <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={displayName}>
                {displayName}
              </span>
              <span className="omnimux-social-subline omnimux-social-table-ellipsis omnimux-social-table-cell-sm" title={hwMeta}>
                {hwMeta}
              </span>
            </div>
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
          <Badge variant={state.badgeVariant} size="sm">
            {state.label}
          </Badge>
        )
      },
    },
    {
      id: 'transport',
      header: t('deviceColTransport'),
      cell: ({ row }) => {
        const isWifi = row.transport === 'wifi'
        const endpoint = formatEndpointSummary(row)
        return (
          <span className="omnimux-social-table-inline-row omnimux-social-table-nowrap" title={`${isWifi ? 'Wi-Fi' : 'USB'} ${endpoint}`}>
            {isWifi ? <WifiIcon size={13} /> : <UsbIcon size={13} />}
            <span>{isWifi ? t('deviceTransportWifi') : t('deviceTransportUsb')}</span>
            <span className="omnimux-social-muted-tag omnimux-social-mono-inline">{endpoint}</span>
          </span>
        )
      },
    },
    {
      id: 'group',
      header: t('deviceColGroup'),
      cell: ({ row }) => {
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
          return <span className="omnimux-social-subline">0</span>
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
      id: 'network',
      header: t('deviceColNetwork'),
      cell: ({ row }) => {
        const text = row.networkNote || row.exitTag || '—'
        return (
          <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={text}>
            {text}
          </span>
        )
      },
    },
    {
      id: 'battery',
      header: t('deviceColBattery'),
      cell: ({ row }) => (
        <span className="omnimux-social-table-nowrap">
          {typeof row.batteryLevel === 'number' ? `${row.batteryLevel}%` : '—'}
        </span>
      ),
    },
    {
      id: 'actions',
      header: t('colActions'),
      align: 'right',
      cell: ({ row }) => (
        <div className="omnimux-social-table-actions omnimux-social-table-nowrap" onClick={(e) => e.stopPropagation()}>
          <Button
            variant="secondary"
            size="xs"
            disabled={isDeviceBusy?.(row.id)}
            data-device-screen-btn={row.id}
            onClick={() => onOpenScreen?.(row)}
          >
            {t('deviceOpenScreenBtn')}
          </Button>
          <Button
            variant="outline"
            size="xs"
            data-device-inspect-btn={row.id}
            onClick={() => onInspect?.(row)}
          >
            {t('inspectAction')}
          </Button>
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
