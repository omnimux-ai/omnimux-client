import { Badge, Button } from 'dsh-ui-kit'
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

export function AccountCard({
  account,
  t,
  busyId,
  onSelect,
  onToggleAgent,
  onLaunchBrowser,
  onProbeLogin,
}) {
  const plat = resolvePlatformInfo(account.platform)
  const cons = account.consistency || { level: 'warn', score: 0 }
  const isBusy = busyId === account.id

  return (
    <div
      className="omnimux-social-card omnimux-social-card-interactive"
      data-account-id={account.id}
      role="button"
      tabIndex={0}
      aria-label={account.handle}
      onClick={() => onSelect(account)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onSelect(account)
        }
      }}
    >
      <div className="omnimux-social-card-head">
        <div className="omnimux-social-card-title">
          <PlatformGlyph platform={account.platform} size={15} />
          <span>{account.handle}</span>
        </div>
        <Badge variant={loginBadgeVariant(account.loginState)}>
          {loginLabel(account.loginState, t)}
        </Badge>
      </div>

      <div className="omnimux-social-kv-list">
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('colPlatform')}</span>
          <span className="omnimux-social-kv-v">{plat.label}</span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('colProfile')}</span>
          <span className="omnimux-social-kv-v">
            {account.profileName || account.profileId || t('unassigned')}
          </span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('colProxy')}</span>
          <span className="omnimux-social-kv-v">{account.proxyLabel || t('unassigned')}</span>
        </div>
        <div className="omnimux-social-kv">
          <span className="omnimux-social-kv-k">{t('colConsistency')}</span>
          <Badge variant={consistencyBadgeVariant(cons.level)}>
            {`${consistencyLabel(cons.level, t)} ${cons.score}`}
          </Badge>
        </div>
      </div>

      <div
        className="omnimux-social-toolbar-row"
        onClick={(e) => e.stopPropagation()}
      >
        <Button
          variant={account.agent_usable ? 'primary' : 'outline'}
          size="xs"
          role="switch"
          aria-checked={Boolean(account.agent_usable)}
          disabled={isBusy}
          data-agent-toggle={account.id}
          onClick={() => onToggleAgent(account, !account.agent_usable)}
        >
          {account.agent_usable ? t('agentUsableOn') : t('agentUsableOff')}
        </Button>

        <div className="omnimux-social-row">
          <Button
            variant="secondary"
            size="xs"
            disabled={isBusy}
            onClick={() => onProbeLogin(account)}
          >
            {t('probeLogin')}
          </Button>
          <Button
            variant="primary"
            size="xs"
            disabled={isBusy || !account.profileId}
            onClick={() => onLaunchBrowser(account)}
          >
            {t('openBrowser')}
          </Button>
        </div>
      </div>
    </div>
  )
}
