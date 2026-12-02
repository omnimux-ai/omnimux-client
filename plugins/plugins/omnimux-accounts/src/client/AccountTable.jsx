import { Badge, Button, Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from 'dsh-ui-kit'
import { isSeatFrozen, pickAccountSeat } from 'dsh-ui-kit/social-seat'
import { AccountMenu, AgentSwitch } from './account-controls.jsx'
import { Avatar, GroupChip, PlatformChip, StatusDot } from './chips.jsx'
import { accountKey, fmt, localeText, relativeTime, selectAllState } from './view.js'

const COLUMNS = [
  { id: 'name', labelKey: 'sort.display_name', sortKey: 'display_name' },
  { id: 'platform', labelKey: 'sort.platform', sortKey: 'platform' },
  { id: 'group', labelKey: 'group', sortKey: null },
  { id: 'status', labelKey: 'sort.status', sortKey: 'status' },
  { id: 'lastUsed', labelKey: 'sort.lastUsed', sortKey: 'last_used_at' },
]

/**
 * Dense table view. Preserves sticky thead, sortable headers, cellmenu
 * overflow menu positioning, channel/seat badges, and inspector trigger.
 * @param {{
 *   t: (key: string) => string,
 *   accounts: Array<Record<string, unknown>>,
 *   selected: Set<string>,
 *   sortKey: string,
 *   sortDir: 'asc' | 'desc',
 *   busy: string,
 *   onSortHeader: (key: string) => void,
 *   onToggleSelect: (id: string) => void,
 *   onToggleSelectAll: () => void,
 *   onInspect?: (account: Record<string, unknown>) => void,
 *   onReauthorize?: (platform: string, accountId?: string, provider?: string) => void,
 *   onAgentToggle: (id: string, next: boolean) => void,
 *   onDisconnect: (id: string, name: string) => void,
 * }} props
 */
export function AccountTable(props) {
  const {
    t,
    accounts,
    selected,
    sortKey,
    sortDir,
    busy = '',
    onSortHeader,
    onToggleSelect,
    onToggleSelectAll,
    onInspect,
    onReauthorize,
    onAgentToggle,
    onDisconnect,
  } = props
  const disabled = busy !== ''
  const checkState = selectAllState(accounts, selected)

  /**
   * @param {Record<string, unknown>} account
   */
  const rowName = (account) => [account.display_name, account.username, account.name]
    .find((value) => typeof value === 'string' && value !== '') || String(account.id)

  return (
    <div className="omnimux-accounts-tablewrap">
      <Table className="omnimux-accounts-table" stickyHeader dense>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="omnimux-accounts-table-check">
              <input
                type="checkbox"
                checked={checkState.all}
                ref={(node) => {
                  if (node) node.indeterminate = checkState.some && !checkState.all
                }}
                aria-label={t('bulk.selectAll')}
                disabled={disabled || accounts.length === 0}
                onChange={onToggleSelectAll}
              />
            </TableHead>
            {COLUMNS.map((column) => (
              column.sortKey ? (
                <TableHead
                  key={column.id}
                  scope="col"
                  sortable
                  disabled={disabled}
                  sortDirection={sortKey === column.sortKey ? sortDir : null}
                  onClick={disabled ? undefined : () => { onSortHeader(column.sortKey) }}
                >
                  {t(column.labelKey)}
                </TableHead>
              ) : (
                <TableHead key={column.id} scope="col">
                  {t(column.labelKey)}
                </TableHead>
              )
            ))}
            <TableHead scope="col">{t('card.agentUsable')}</TableHead>
            <TableHead scope="col">{t('card.menu')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.map((account) => {
            const id = String(account.id)
            const rowKey = accountKey(account)
            const name = rowName(account)
            const username = typeof account.username === 'string' && account.username !== '' ? `@${account.username}` : ''
            const platform = typeof account.platform === 'string' ? account.platform : ''
            const provider = typeof account.provider === 'string' ? account.provider : ''
            const status = typeof account.status === 'string' ? account.status : ''
            const statusLabel = localeText(t, `status.${status}`, status)
            const seat = pickAccountSeat(account.seat)
            const seatFrozen = isSeatFrozen(seat)
            const needsReauth = (status === 'expired' || status === 'expiring' || status === 'error') && platform !== ''
            const lastUsed = typeof account.last_used_at === 'string' ? relativeTime(account.last_used_at) : ''
            const isSelected = selected.has(rowKey)
            return (
              <TableRow
                key={rowKey}
                selected={isSelected}
                className={isSelected ? 'omnimux-accounts-row-selected' : undefined}
                data-busy={busy === rowKey || busy === id}
              >
                <TableCell className="omnimux-accounts-table-check">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    aria-label={fmt(t('bulk.selectRow'), { name })}
                    disabled={disabled}
                    onChange={() => { onToggleSelect(rowKey) }}
                  />
                </TableCell>
                <TableCell>
                  <div className="omnimux-accounts-cell-id">
                    <Avatar account={account} t={t} />
                    <div className="omnimux-accounts-id">
                      <span className="omnimux-accounts-name">{name}</span>
                      {username !== '' ? <span className="omnimux-accounts-username">{username}</span> : null}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="omnimux-accounts-chips">
                    {platform !== '' ? <PlatformChip platform={platform} t={t} /> : null}
                    {provider !== '' ? (
                      <Badge variant="neutral" shape="capsule" size="sm" className="omnimux-accounts-chip">
                        {localeText(t, `provider.${provider}`, provider)}
                      </Badge>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  {typeof account.group === 'string' && account.group !== '' ? (
                    <GroupChip group={account.group} />
                  ) : null}
                </TableCell>
                <TableCell>
                  {status !== '' ? (
                    <div className="omnimux-accounts-table-statusrow">
                      <div className={`omnimux-accounts-status omnimux-accounts-status--${status}`}>
                        <StatusDot status={status} label={statusLabel} />
                        <span>{statusLabel}</span>
                      </div>
                      {seatFrozen ? (
                        <Badge variant={seat?.status === 'unactivated' ? 'warning' : 'error'} shape="capsule" size="sm" className="omnimux-accounts-chip">
                          {localeText(t, `seat.status.${seat?.status}`, 'frozen')}
                        </Badge>
                      ) : null}
                      {needsReauth && typeof onReauthorize === 'function' ? (
                        <Button
                          variant="outline"
                          size="xs"
                          className="omnimux-accounts-reauth-btn"
                          disabled={disabled}
                          onClick={() => { onReauthorize(platform, id, provider || undefined) }}
                        >
                          {t('action.reauthorize')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </TableCell>
                <TableCell>
                  {lastUsed !== '' ? (
                    <span className="omnimux-accounts-meta">{lastUsed}</span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <AgentSwitch
                    t={t}
                    checked={account.agent_usable !== false}
                    disabled={disabled}
                    onToggle={(next) => { onAgentToggle(id, next, provider || undefined) }}
                  />
                </TableCell>
                <TableCell>
                  <span className="omnimux-accounts-cellmenu">
                    <AccountMenu t={t} name={name} disabled={disabled} needsReauth={needsReauth} onInspect={typeof onInspect === 'function' ? () => { onInspect(account) } : undefined} onReauthorize={needsReauth && typeof onReauthorize === 'function' ? () => { onReauthorize(platform, id, provider || undefined) } : undefined} onDisconnect={() => { onDisconnect(id, name, provider || undefined) }} />
                  </span>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
