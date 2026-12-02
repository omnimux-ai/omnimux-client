import { Badge, Button, DataTable } from 'dsh-ui-kit'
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
  onSelect,
  onToggleAgent,
  onLaunchBrowser,
}) {
  const columns = [
    {
      id: 'handle',
      header: t('colAccount'),
      cell: ({ row }) => (
        <Button variant="ghost" size="sm" onClick={() => onSelect(row)}>
          <PlatformGlyph platform={row.platform} size={14} />
          <span>{row.handle}</span>
        </Button>
      ),
    },
    {
      id: 'platform',
      header: t('colPlatform'),
      cell: ({ row }) => <span>{resolvePlatformInfo(row.platform).label}</span>,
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
        <Badge variant={loginBadgeVariant(row.loginState)}>
          {loginLabel(row.loginState, t)}
        </Badge>
      ),
    },
    {
      id: 'consistency',
      header: t('colConsistency'),
      cell: ({ row }) => {
        const cons = row.consistency || { level: 'warn', score: 0 }
        return (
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
        <Button
          variant={row.agent_usable ? 'primary' : 'outline'}
          size="xs"
          role="switch"
          aria-checked={Boolean(row.agent_usable)}
          disabled={busyId === row.id}
          onClick={() => onToggleAgent(row, !row.agent_usable)}
        >
          {row.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}
        </Button>
      ),
    },
    {
      id: 'actions',
      header: t('colActions'),
      align: 'right',
      cell: ({ row }) => (
        <div className="omnimux-social-row">
          <Button variant="secondary" size="xs" onClick={() => onSelect(row)}>
            {t('inspectorTitle')}
          </Button>
          <Button
            variant="primary"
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
