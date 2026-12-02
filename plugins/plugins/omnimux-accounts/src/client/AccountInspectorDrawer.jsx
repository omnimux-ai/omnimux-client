import { useEffect, useRef, useState } from 'react'
import { Badge, Button, Divider, Drawer, InputField, ModalDialog } from 'dsh-ui-kit'
import {
  SOCIAL_SEAT_CODES,
  computeSeatRenewPreview,
  formatSeatDate,
  isSeatFrozen,
  pickAccountSeat,
  seatGraceDaysRemaining,
} from 'dsh-ui-kit/social-seat'
import { AgentSwitch } from './account-controls.jsx'
import { Avatar, PlatformChip } from './chips.jsx'
import { accountKey, fmt, localeText } from './view.js'

function capabilityLabelKey(capabilities) {
  if (!capabilities || typeof capabilities !== 'object') return ''
  if (capabilities.publish_direct === true) return 'cap.direct'
  if (capabilities.upload_draft === true) return 'cap.draft'
  if (capabilities.upload_draft === false && capabilities.publish_direct === false) return 'cap.noScope'
  return ''
}

function mapSeatErrorMessage(t, seatError, fallback, maxValidityDays) {
  const code = seatError?.code || ''
  if (code === SOCIAL_SEAT_CODES.QUOTA) return t('seat.err.quota')
  if (code === SOCIAL_SEAT_CODES.CAP) return t('seat.err.cap')
  if (code === SOCIAL_SEAT_CODES.EXPIRED) return t('seat.err.expired')
  if (code === SOCIAL_SEAT_CODES.RENEW_LIMIT) {
    return fmt(t('seat.err.renewLimit'), { days: seatError?.max_validity_days ?? maxValidityDays ?? 90 })
  }
  if (code === SOCIAL_SEAT_CODES.SWAP_LIMIT) return t('seat.err.swapLimit')
  return fallback || t('seat.err.generic')
}

/**
 * Right slide-over Inspector Drawer showing account channel, lane, capabilities,
 * seat billing details, UI-Only manual renewal confirmation, group editor, and
 * Agent toggle / disconnect actions.
 */
export function AccountInspectorDrawer({
  t,
  account,
  seats = null,
  busy = '',
  renewingId = '',
  onClose,
  onPatch,
  onRenewSeat,
  onReauthorize,
  onDisconnect,
}) {
  const id = account ? String(account.id) : ''
  const rowKey = account ? accountKey(account) : ''
  const name = account
    ? ([account.display_name, account.username, account.name].find((v) => typeof v === 'string' && v !== '') || id)
    : ''
  const username = account && typeof account.username === 'string' && account.username !== '' ? `@${account.username}` : ''
  const platform = account && typeof account.platform === 'string' ? account.platform : ''
  const provider = account && typeof account.provider === 'string' ? account.provider : 'tiktok_direct'
  const lane = account && typeof account.lane === 'string' ? account.lane : 'api'
  const status = account && typeof account.status === 'string' ? account.status : ''
  const capKey = capabilityLabelKey(account?.capabilities)
  const seat = pickAccountSeat(account?.seat)
  const graceDays = seatGraceDaysRemaining(seat)
  const expiresDate = formatSeatDate(seat?.expires_at)
  const renewPreview = seat ? computeSeatRenewPreview(seat) : null
  const maxValidityDays = seats?.max_validity_days ?? 90
  const maxAllowedDate = new Date(Date.now() + maxValidityDays * 86_400_000).toISOString().slice(0, 10)
  const exceedsMaxDays = Boolean(renewPreview && renewPreview.toDate > maxAllowedDate)
  const blockedByLimit = seat?.renew_blocked_reason === SOCIAL_SEAT_CODES.RENEW_LIMIT || exceedsMaxDays
  const nonRenewableFrozen = Boolean(seat && seat.status === 'frozen' && seat.can_renew === false)
  const seatStatusVariant = isSeatFrozen(seat) ? (seat?.status === 'unactivated' ? 'warning' : 'error') : 'success'
  const renewCredits = seat?.price_credits ?? seats?.seat_price_credits ?? 20
  const isUnactivated = seat?.status === 'unactivated'
  const isRenewing = Boolean(rowKey && (renewingId === rowKey || renewingId === id))
  const isBusy = busy !== '' || isRenewing

  const [groupDraft, setGroupDraft] = useState('')
  const [groupSaving, setGroupSaving] = useState(false)
  const [renewConfirmOpen, setRenewConfirmOpen] = useState(false)
  const [seatErrorText, setSeatErrorText] = useState('')
  const renewConfirmLockRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    setGroupDraft(typeof account?.group === 'string' ? account.group : '')
    setSeatErrorText('')
    setRenewConfirmOpen(false)
    renewConfirmLockRef.current = false
  }, [rowKey, account?.group])

  const handleSaveGroup = async (event) => {
    event?.preventDefault?.()
    if (!account || typeof onPatch !== 'function' || groupSaving) return
    setGroupSaving(true)
    try {
      await onPatch(id, { group: groupDraft.trim() === '' ? null : groupDraft.trim() }, { provider })
    } finally {
      if (mountedRef.current) setGroupSaving(false)
    }
  }

  const handleConfirmRenew = async () => {
    if (!account || typeof onRenewSeat !== 'function' || renewConfirmLockRef.current) return
    renewConfirmLockRef.current = true
    setSeatErrorText('')
    try {
      const res = await onRenewSeat(account)
      if (!mountedRef.current) return
      if (res?.ok) {
        setRenewConfirmOpen(false)
      } else {
        setRenewConfirmOpen(false)
        setSeatErrorText(mapSeatErrorMessage(t, res?.seatError, res?.error, maxValidityDays))
      }
    } finally {
      renewConfirmLockRef.current = false
    }
  }

  const drawerFooter = account ? (
    <div className="omnimux-accounts-drawer-footer">
      {(status === 'expired' || status === 'expiring' || status === 'error') && typeof onReauthorize === 'function' ? (
        <Button
          variant="outline"
          size="sm"
          disabled={isBusy}
          onClick={() => { onReauthorize(platform, id, provider) }}
        >
          {t('action.reauthorize')}
        </Button>
      ) : null}
      {typeof onDisconnect === 'function' ? (
        <Button
          variant="danger"
          size="sm"
          disabled={isBusy}
          onClick={() => { onDisconnect(id, name, provider) }}
        >
          {t('disconnect')}
        </Button>
      ) : null}
    </div>
  ) : undefined

  return (
    <>
      <Drawer
        open={Boolean(account)}
        onClose={() => { if (!renewConfirmOpen && !isRenewing) onClose?.() }}
        title={account ? name : t('inspector.title')}
        description={account ? (username || localeText(t, `platform.${platform}`, platform)) : undefined}
        placement="right"
        width="min(420px, 100vw)"
        closeLabel={t('close')}
        footer={drawerFooter}
      >
        {account ? (
          <div className="omnimux-accounts-drawer-body">
            <div className="omnimux-accounts-drawer-identity">
              <Avatar account={account} t={t} />
              <div className="omnimux-accounts-drawer-tags">
                {platform !== '' ? <PlatformChip platform={platform} t={t} /> : null}
                <Badge variant="neutral" shape="capsule" size="sm">
                  {localeText(t, `provider.${provider}`, provider)}
                </Badge>
                <Badge variant="neutral" shape="capsule" size="sm">
                  {localeText(t, `lane.${lane}`, lane)}
                </Badge>
              </div>
            </div>

            <div className="omnimux-accounts-drawer-section">
              <div className="omnimux-accounts-drawer-kv">
                <span className="omnimux-accounts-drawer-label">{t('inspector.channel')}</span>
                <span className="omnimux-accounts-drawer-val">{localeText(t, `provider.${provider}`, provider)}</span>
              </div>
              <div className="omnimux-accounts-drawer-kv">
                <span className="omnimux-accounts-drawer-label">{t('inspector.lane')}</span>
                <span className="omnimux-accounts-drawer-val">{localeText(t, `lane.${lane}`, lane)}</span>
              </div>
              {capKey !== '' ? (
                <div className="omnimux-accounts-drawer-kv">
                  <span className="omnimux-accounts-drawer-label">{t('inspector.capabilities')}</span>
                  <Badge variant={capKey === 'cap.direct' ? 'success' : 'neutral'} shape="capsule" size="sm">
                    {t(capKey)}
                  </Badge>
                </div>
              ) : null}
            </div>

            <Divider />

            {seat ? (
              <div className="omnimux-accounts-drawer-section">
                <h4 className="omnimux-accounts-drawer-heading">{t('inspector.seatSection')}</h4>
                <div className="omnimux-accounts-drawer-seatbox">
                  <div className="omnimux-accounts-drawer-kv">
                    <Badge variant={seatStatusVariant} shape="capsule" size="sm">
                      {localeText(t, `seat.status.${seat.status}`, seat.status)}
                    </Badge>
                    {expiresDate !== '' ? (
                      <span className="omnimux-accounts-meta">{fmt(t('seat.expiresAt'), { date: expiresDate })}</span>
                    ) : null}
                  </div>
                  {graceDays !== null && isSeatFrozen(seat) ? (
                    <p className="omnimux-accounts-drawer-hint">
                      {graceDays > 0 ? fmt(t('seat.graceDays'), { days: graceDays }) : t('seat.graceEnding')}
                    </p>
                  ) : null}
                  {blockedByLimit ? (
                    <p className="omnimux-accounts-drawer-hint">
                      {fmt(t('seat.renewLimitReached'), { days: maxValidityDays })}
                    </p>
                  ) : null}
                  {nonRenewableFrozen ? (
                    <p className="omnimux-accounts-drawer-hint">{t('seat.nonRenewableFrozen')}</p>
                  ) : null}
                  {seatErrorText !== '' ? (
                    <p className="omnimux-accounts-error" role="alert">{seatErrorText}</p>
                  ) : null}
                  {!nonRenewableFrozen && (seat.can_renew !== false || isUnactivated || blockedByLimit) ? (
                    <div className="omnimux-accounts-drawer-actions">
                      <Button
                        variant={isSeatFrozen(seat) ? 'primary' : 'outline'}
                        size="sm"
                        disabled={isBusy || blockedByLimit}
                        aria-busy={isRenewing}
                        onClick={() => {
                          setSeatErrorText('')
                          setRenewConfirmOpen(true)
                        }}
                      >
                        {isUnactivated ? t('seat.activateAction') : t('seat.renewAction')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="omnimux-accounts-drawer-hint">{t('inspector.disconnectNote')}</p>
            )}

            <Divider />

            <div className="omnimux-accounts-drawer-section">
              <h4 className="omnimux-accounts-drawer-heading">{t('inspector.controlsSection')}</h4>
              <div className="omnimux-accounts-drawer-kv">
                <span className="omnimux-accounts-switch-label">{t('card.agentUsable')}</span>
                <AgentSwitch
                  t={t}
                  checked={account.agent_usable !== false}
                  disabled={isBusy}
                  onToggle={(next) => { void onPatch?.(id, { agent_usable: next }, { provider }) }}
                />
              </div>
              <form className="omnimux-accounts-drawer-groupform" onSubmit={(e) => { void handleSaveGroup(e) }}>
                <InputField
                  aria-label={t('group')}
                  placeholder={t('inspector.groupPlaceholder')}
                  value={groupDraft}
                  disabled={isBusy || groupSaving}
                  onChange={(event) => { setGroupDraft(event.target.value) }}
                />
                <Button type="submit" variant="outline" size="sm" disabled={isBusy || groupSaving}>
                  {groupSaving ? t('inspector.saving') : t('inspector.saveGroup')}
                </Button>
              </form>
            </div>
          </div>
        ) : null}
      </Drawer>

      <ModalDialog
        open={renewConfirmOpen}
        onClose={() => { if (!isRenewing) setRenewConfirmOpen(false) }}
        title={isUnactivated ? t('seat.activateTitle') : t('seat.renewTitle')}
        description={isUnactivated ? t('seat.activateConfirm') : t('seat.renewConfirm')}
        closeLabel={t('close')}
        size="sm"
        footer={(
          <div className="omnimux-accounts-drawer-footer">
            <Button variant="outline" disabled={isRenewing} onClick={() => { if (!isRenewing) setRenewConfirmOpen(false) }}>
              {t('action.cancel')}
            </Button>
            <Button variant="primary" loading={isRenewing} onClick={() => { void handleConfirmRenew() }}>
              {isUnactivated ? t('seat.activateAction') : t('seat.renewAction')}
            </Button>
          </div>
        )}
      >
        {account && renewPreview ? (
          <div className="omnimux-accounts-renew-preview">
            <div className="omnimux-accounts-drawer-kv">
              <span className="omnimux-accounts-drawer-label">{t('seat.renewField.account')}</span>
              <span className="omnimux-accounts-drawer-val">{name}</span>
            </div>
            <div className="omnimux-accounts-drawer-kv">
              <span className="omnimux-accounts-drawer-label">{t('seat.renewField.cost')}</span>
              <span className="omnimux-accounts-drawer-val">{fmt(t('seat.renewField.costValue'), { credits: renewCredits })}</span>
            </div>
            <div className="omnimux-accounts-drawer-kv">
              <span className="omnimux-accounts-drawer-label">{t('seat.renewField.validity')}</span>
              <span className="omnimux-accounts-drawer-val">{`${renewPreview.fromDate} → ${renewPreview.toDate}`}</span>
            </div>
          </div>
        ) : null}
      </ModalDialog>
    </>
  )
}
