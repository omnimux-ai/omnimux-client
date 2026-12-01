import { Button } from 'dsh-ui-kit'
import { AccountMenu, AgentSwitch } from './account-controls.jsx'
import { Avatar, GroupChip, PlatformChip, StatusDot } from './chips.jsx'
import { fmt, localeText, relativeTime } from './view.js'

/**
 * One account card (grid view). Supports batch selection checkbox, status
 * recovery action ("重新授权"), Agent toggle and overflow actions menu.
 * @param {{
 *   t: (key: string) => string,
 *   account: Record<string, unknown>,
 *   selected?: boolean,
 *   busy: string,
 *   onToggleSelect?: (id: string) => void,
 *   onReauthorize?: (platform: string) => void,
 *   onAgentToggle: (id: string, next: boolean) => void,
 *   onDisconnect: (id: string, name: string) => void,
 * }} props
 */
export function AccountCard({
  t,
  account,
  selected = false,
  busy = '',
  onToggleSelect,
  onReauthorize,
  onAgentToggle,
  onDisconnect,
}) {
  const id = String(account.id)
  const name = [account.display_name, account.username, account.name]
    .find((value) => typeof value === 'string' && value !== '') || id
  const username = typeof account.username === 'string' && account.username !== ''
    ? `@${account.username}`
    : ''
  const platform = typeof account.platform === 'string' ? account.platform : ''
  const status = typeof account.status === 'string' ? account.status : ''
  const statusLabel = localeText(t, `status.${status}`, status)
  const agentUsable = account.agent_usable !== false
  const lastUsed = typeof account.last_used_at === 'string' ? relativeTime(account.last_used_at) : ''
  const expiresSoon = status === 'expiring' && typeof account.expires_at === 'string'
  const needsReauth = (status === 'expired' || status === 'expiring' || status === 'error') && platform !== ''
  const disabled = busy !== ''

  return (
    <article
      className="omnimux-accounts-card"
      data-busy={busy === id}
      data-selected={selected ? 'true' : 'false'}
    >
      <div className="omnimux-accounts-card-head">
        {typeof onToggleSelect === 'function' ? (
          <input
            type="checkbox"
            className="omnimux-accounts-card-check"
            checked={selected}
            aria-label={fmt(t('bulk.selectRow'), { name })}
            disabled={disabled}
            onChange={() => { onToggleSelect(id) }}
          />
        ) : null}
        <Avatar account={account} t={t} />
        <div className="omnimux-accounts-id">
          <h3 className="omnimux-accounts-name">{name}</h3>
          {username !== '' ? <p className="omnimux-accounts-username">{username}</p> : null}
        </div>
      </div>
      {typeof account.platform === 'string' || typeof account.group === 'string' ? (
        <div className="omnimux-accounts-chips">
          {platform !== '' ? (
            <PlatformChip platform={platform} t={t} />
          ) : null}
          {typeof account.group === 'string' && account.group !== '' ? (
            <GroupChip group={account.group} />
          ) : null}
        </div>
      ) : null}
      {status !== '' ? (
        <div className={`omnimux-accounts-status omnimux-accounts-status--${status}`}>
          <StatusDot status={status} label={statusLabel} />
          <span>{statusLabel}</span>
          {expiresSoon ? (
            <span className="omnimux-accounts-expiry">{fmt(t('card.expiresIn'), { time: relativeTime(account.expires_at) })}</span>
          ) : null}
        </div>
      ) : null}
      {lastUsed !== '' ? (
        <p className="omnimux-accounts-meta">{fmt(t('card.lastUsed'), { time: lastUsed })}</p>
      ) : null}
      <div className="omnimux-accounts-switchrow">
        <div className="omnimux-accounts-switch-group">
          <AgentSwitch
            t={t}
            checked={agentUsable}
            disabled={disabled}
            onToggle={(next) => { onAgentToggle(id, next) }}
          />
          <span className="omnimux-accounts-switch-label">{t('card.agentUsable')}</span>
        </div>
        {needsReauth && typeof onReauthorize === 'function' ? (
          <Button
            variant="outline"
            size="xs"
            className="omnimux-accounts-reauth-btn"
            disabled={disabled}
            onClick={() => { onReauthorize(platform, id) }}
          >
            {t('action.reauthorize')}
          </Button>
        ) : null}
      </div>
      <AccountMenu t={t} name={name} disabled={disabled} needsReauth={needsReauth} onReauthorize={needsReauth && typeof onReauthorize === 'function' ? () => { onReauthorize(platform, id) } : undefined} onDisconnect={() => { onDisconnect(id, name) }} />
    </article>
  )
}
