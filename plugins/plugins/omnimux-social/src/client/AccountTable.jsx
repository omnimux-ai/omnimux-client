import { Badge, Button, DataTable } from 'dsh-ui-kit'
import { SelectionCheckbox } from './AccountCard.jsx'
import { PlatformGlyph, resolvePlatformInfo } from './platforms.js'

function loginBadgeVariant(state) {
  if (state === 'logged_in') return 'success'
  if (state === 'expired' || state === 'suspended') return 'error'
  if (state === 'needs_login') return 'warning'
  return 'neutral'
}

function loginLabel(state, t) {
  if (state === 'logged_in') return t('loginLoggedIn')
  if (state === 'expired') return t('loginExpired')
  if (state === 'suspended') return t('loginSuspended')
  if (state === 'needs_login') return t('loginNeedsLogin')
  return t('loginUnknown')
}

function consistencyBadgeVariant(level) {
  if (level === 'pass') return 'success'
  if (level === 'high') return 'error'
  return 'warning'
}

function consistencyLabel(level, t) {
  if (level === 'pass') return t('consistencyPass')
  if (level === 'high') return t('consistencyHigh')
  return t('consistencyWarn')
}

export function AccountTable({
  accounts,
  t,
  busyId,
  selectedIds,
  allSelected = false,
  someSelected = false,
  onSelect,
  onToggleSelect,
  onToggleSelectAll,
  onToggleAgent,
  onLaunchBrowser,
}) {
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
              <PlatformGlyph platform={row.platform} size={14} />
              <span>{row.handle}</span>
              <span className="omnimux-social-muted-tag">{resolvePlatformInfo(row.platform).label}</span>
            </Button>
          </div>
        )
      },
    },
    {
      id: 'group',
      header: t('colGroup'),
      cell: ({ row }) => <span>{row.group || 'default'}</span>,
    },
    {
      id: 'profile',
      header: t('colProfile'),
      cell: ({ row }) => <span>{row.profileName || row.profileId || t('unassigned')}</span>,
    },
    {
      id: 'proxy',
      header: t('colProxy'),
      cell: ({ row }) => <span>{row.proxyLabel || t('unassigned')}</span>,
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
        const cons = row.consistency || { level: 'warn', score: 0 }
        return cons.level === 'pass' ? (
          <span className="omnimux-social-muted-tag">{`${consistencyLabel(cons.level, t)} ${cons.score}`}</span>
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
      cell: ({ row }) => (
        <div className="omnimux-social-inline-switch-wrap">
          <Button
            variant="ghost"
            size="xs"
            staticScale
            className="omnimux-social-switch"
            role="switch"
            aria-checked={Boolean(row.agent_usable)}
            aria-label={row.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}
            disabled={busyId === row.id}
            onClick={() => onToggleAgent(row, !row.agent_usable)}
          >
            <span className="omnimux-social-switch-thumb" />
          </Button>
          <span>{row.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}</span>
        </div>
      ),
    },
    {
      id: 'actions',
      header: t('colActions'),
      align: 'right',
      cell: ({ row }) => (
        <div className="omnimux-social-row">
          <Button variant="ghost" size="xs" onClick={() => onSelect(row)}>
            {t('inspectAction')}
          </Button>
          <Button
            variant="secondary"
            size="xs"
            disabled={busyId === row.id || !row.profileId}
            onClick={() => onLaunchBrowser(row)}
          >
            {t('openBrowser')}
          </Button>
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
