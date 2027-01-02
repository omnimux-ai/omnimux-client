import { Badge, Button, DataTable } from 'dsh-ui-kit'
import {
  consistencyBadgeVariant,
  consistencyLabel,
  formatNetStatusLabel,
  loginBadgeVariant,
  loginLabel,
  resolveAccountNetStatus,
  SelectionCheckbox,
} from './AccountCard.jsx'
import { PhoneDeviceIcon } from './icons.jsx'
import { formatGroupLabel, PlatformBadge, resolvePlatformInfo } from './platforms.js'

export function AccountTable({
  accounts,
  t,
  busyId,
  busyIds,
  networkResults = {},
  selectedIds,
  allSelected = false,
  someSelected = false,
  onSelect,
  onToggleSelect,
  onToggleSelectAll,
  onToggleAgent,
  onLaunchBrowser,
  onProbeLogin,
  onRelogin,
}) {
  const isRowBusy = (id) => Boolean(busyIds?.has?.(id) || busyId === id)

  const columns = [
    {
      id: 'handle',
      header: onToggleSelectAll ? (
        <div className="omnimux-social-table-acc-head">
          <SelectionCheckbox
            checked={allSelected ? true : someSelected ? 'mixed' : false}
            label={t('selectAllAccounts')}
            dataProps={{ 'data-account-select-all': 'table' }}
            onToggle={() => onToggleSelectAll()}
          />
          <span>{t('colAccount')}</span>
        </div>
      ) : t('colAccount'),
      cell: ({ row }) => {
        const isSel = Boolean(selectedIds?.has?.(row.id))
        const hasDistinctDisplayName = Boolean(
          row.displayName && row.displayName.trim() && row.displayName.trim() !== row.handle,
        )
        const primaryName = hasDistinctDisplayName ? row.displayName : row.handle
        const platformLabel = resolvePlatformInfo(row.platform).label
        return (
          <div className="omnimux-social-table-acc-cell">
            {onToggleSelect && (
              <SelectionCheckbox
                checked={isSel}
                label={`${t('selectAccount')} ${row.handle}`}
                dataProps={{ 'data-account-check': row.id }}
                onToggle={(shiftKey) => onToggleSelect(row, shiftKey)}
              />
            )}
            <Button variant="ghost" size="sm" onClick={() => onSelect(row)}>
              <PlatformBadge platform={row.platform} size={18} shape="rounded" />
              <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={primaryName}>
                {primaryName}
              </span>
              {hasDistinctDisplayName && (
                <span className="omnimux-social-muted-tag omnimux-social-table-ellipsis omnimux-social-table-cell-sm" title={row.handle}>
                  {row.handle}
                </span>
              )}
              <span className="omnimux-social-muted-tag omnimux-social-table-nowrap">{platformLabel}</span>
            </Button>
          </div>
        )
      },
    },
    {
      id: 'group',
      header: t('colGroup'),
      cell: ({ row }) => {
        const groupLabel = formatGroupLabel(row.group ?? row.groupName, t)
        return (
          <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-sm" title={groupLabel}>
            {groupLabel}
          </span>
        )
      },
    },
    {
      id: 'profile',
      header: t('colProfile'),
      cell: ({ row }) => {
        if (row.runtimeKind === 'official_api') {
          return <Badge variant="info">{t('runtimeOfficialApi')}</Badge>
        }
        if (row.runtimeKind === 'device') {
          const deviceLabel = row.deviceName || row.deviceId || t('deviceUnboundLabel')
          return (
            <span className="omnimux-social-table-inline-row">
              <PhoneDeviceIcon size={13} />
              <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={deviceLabel}>
                {deviceLabel}
              </span>
              {row.deviceTransport && (
                <span className="omnimux-social-muted-tag omnimux-social-table-nowrap">
                  {row.deviceTransport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')}
                </span>
              )}
            </span>
          )
        }
        const profileLabel = row.profileName || row.profileId || t('unassigned')
        return (
          <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={profileLabel}>
            {profileLabel}
          </span>
        )
      },
    },
    {
      id: 'proxy',
      header: t('colProxy'),
      cell: ({ row }) => {
        if (row.runtimeKind === 'official_api') {
          return <span className="omnimux-social-muted-tag">—</span>
        }
        if (row.runtimeKind === 'device') {
          const deviceNet = row.deviceNetworkNote || row.deviceExitTag || '—'
          return (
            <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={deviceNet}>
              {deviceNet}
            </span>
          )
        }
        const currentProxyId = row.resolvedProxyId || row.proxyId || null
        const netStatus = resolveAccountNetStatus(row, networkResults[row.id] || null)
        const netLabel = formatNetStatusLabel(netStatus, t)
        const proxyLabel = row.proxyLabel || t('directProxyShort')
        return (
          <div className="omnimux-social-table-inline-row">
            <span className="omnimux-social-table-ellipsis omnimux-social-table-cell-md" title={proxyLabel}>
              {proxyLabel}
            </span>
            {(row.proxyLabel || currentProxyId) && netLabel && (
              <span
                className="omnimux-social-net-pill"
                data-tone={netStatus.ok ? 'ok' : 'error'}
                data-account-net={row.id}
                title={netStatus.ok ? (netStatus.exitIp || t('networkOk')) : (netStatus.error || t('networkFailed'))}
              >
                {netLabel}
              </span>
            )}
          </div>
        )
      },
    },
    {
      id: 'login',
      header: t('colLogin'),
      cell: ({ row }) => (
        row.loginState === 'logged_in' ? (
          <span className="omnimux-social-status-dot" data-tone="success">
            <span className="omnimux-social-dot" aria-hidden="true" />
            <span>{loginLabel(row.loginState, t)}</span>
          </span>
        ) : (
          <Badge variant={loginBadgeVariant(row.loginState)}>
            {loginLabel(row.loginState, t)}
          </Badge>
        )
      ),
    },
    {
      id: 'consistency',
      header: t('colConsistency'),
      cell: ({ row }) => {
        if (row.runtimeKind === 'official_api') {
          return <span className="omnimux-social-muted-tag">—</span>
        }
        const cons = row.consistency || { level: 'warn', score: 0 }
        return cons.level === 'pass' ? (
          <span className="omnimux-social-muted-tag omnimux-social-table-nowrap">{`${consistencyLabel(cons.level, t)} ${cons.score}`}</span>
        ) : (
          <Badge variant={consistencyBadgeVariant(cons.level)}>
            {`${consistencyLabel(cons.level, t)} ${cons.score}`}
          </Badge>
        )
      },
    },
    {
      id: 'agent',
      header: t('colAgent'),
      cell: ({ row }) => {
        const agentEnabled = Boolean(row.agent_usable ?? row.agentUsable)
        return (
          <div className="omnimux-social-inline-switch-wrap">
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-switch"
              role="switch"
              aria-checked={agentEnabled}
              aria-label={t('agentUsableOn')}
              disabled={isRowBusy(row.id)}
              onClick={() => onToggleAgent(row, !agentEnabled)}
            >
              <span className="omnimux-social-switch-thumb" />
            </Button>
            <span>{agentEnabled ? t('agentUsableOn') : t('agentUsableOff')}</span>
          </div>
        )
      },
    },
    {
      id: 'actions',
      header: t('colActions'),
      align: 'right',
      cell: ({ row }) => (
        <div className="omnimux-social-table-inline-row">
          <Button variant="ghost" size="xs" onClick={() => onSelect(row)}>
            {t('inspectAction')}
          </Button>
          {row.runtimeKind === 'official_api' ? (
            row.loginState === 'expired' ? (
              <Button
                variant="primary"
                size="xs"
                disabled={isRowBusy(row.id)}
                onClick={() => onRelogin?.(row)}
              >
                {t('officialReconnectBtn')}
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="xs"
                disabled={isRowBusy(row.id)}
                onClick={() => onProbeLogin?.(row)}
              >
                {t('refresh')}
              </Button>
            )
          ) : (
            <Button
              variant="secondary"
              size="xs"
              disabled={isRowBusy(row.id) || (row.runtimeKind === 'device' ? !row.deviceId : !row.profileId)}
              onClick={() => onLaunchBrowser(row)}
            >
              {row.runtimeKind === 'device' ? t('deviceOpenScreenBtn') : t('openBrowser')}
            </Button>
          )}
        </div>
      ),
    },
  ]

  return (
    <DataTable
      data={accounts}
      columns={columns}
      rowKey="id"
      emptyTitle={t('emptyAccountsTitle')}
    />
  )
}
