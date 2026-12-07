import { useEffect, useRef, useState } from 'react'
import { Badge, Button, ConfirmModal, CopyButton, Drawer, DropdownSelect, InputField } from 'dsh-ui-kit'
import { formatPersonaLabel } from './AccountCard.jsx'
import { api } from './api.js'
import { formatProxyOptionLabel, PlatformGlyph, resolvePlatformInfo } from './platforms.js'
import { LOGIN_STATUS_KEYS, loginBadgeVariant, useLoginSession } from './use-login-session.js'

function consistencyVariant(level) {
  if (level === 'pass') return 'success'
  if (level === 'high') return 'error'
  return 'warning'
}

function consistencyLabel(level, t) {
  if (level === 'pass') return t('consistencyPass')
  if (level === 'high') return t('consistencyHigh')
  return t('consistencyWarn')
}

export function AccountInspectorDrawer({
  account,
  proxies,
  t,
  reloginRequest,
  onReloginHandled,
  onClose,
  onNotify,
  onChanged,
  loginPollIntervalMs = 900,
}) {
  const [busy, setBusy] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [group, setGroup] = useState('default')
  const [notes, setNotes] = useState('')
  const handledReloginNonceRef = useRef(null)
  const loginWatcher = useLoginSession({
    pollIntervalMs: loginPollIntervalMs,
    onCompleted: () => {
      void onChanged?.()
    },
    onError: (msg) => {
      onNotify?.(msg, true)
    },
  })

  useEffect(() => {
    loginWatcher.reset({ cancelActive: true })
  }, [account?.id])

  useEffect(() => {
    if (!account) return
    setDisplayName(account.displayName || account.handle || '')
    setGroup(account.group || 'default')
    setNotes(account.notes || '')
  }, [account?.id, account?.displayName, account?.handle, account?.group, account?.notes])

  useEffect(() => {
    if (!reloginRequest || !account || reloginRequest.accountId !== account.id) return
    if (handledReloginNonceRef.current === reloginRequest.nonce) return
    handledReloginNonceRef.current = reloginRequest.nonce
    onReloginHandled?.()
    void loginWatcher.start({
      accountId: account.id,
      forceReauth: true,
      autoClose: true,
    })
  }, [reloginRequest, account?.id])

  if (!account) return null

  const handleCloseDrawer = () => {
    loginWatcher.reset({ cancelActive: true })
    onClose?.()
  }

  const plat = resolvePlatformInfo(account.platform)
  const cons = account.consistency || { level: 'warn', score: 0, checks: [], remediation: [] }
  const personaLabel = formatPersonaLabel(account.profilePersona)
  const nextDisplayName = displayName.trim() || account.handle
  const nextGroup = group.trim() || 'default'
  const origDisplayName = account.displayName || account.handle
  const origGroup = account.group || 'default'
  const origNotes = account.notes || ''
  const basicDirty = nextDisplayName !== origDisplayName || nextGroup !== origGroup || notes !== origNotes

  const proxyOptions = [
    { value: 'none', label: t('unassigned') },
    ...proxies.map((px) => ({ value: px.id, label: formatProxyOptionLabel(px) })),
  ]

  const runAction = async (fn, { closeOnSuccess = false } = {}) => {
    setBusy(true)
    try {
      await fn()
      await onChanged()
      if (closeOnSuccess) onClose()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Drawer
        open={Boolean(account)}
        onClose={handleCloseDrawer}
        title={t('inspectorTitle')}
        width={440}
        footer={
          <div className="omnimux-social-toolbar-row">
            <Button
              variant="danger"
              size="sm"
              disabled={busy}
              onClick={() => setConfirmDeleteOpen(true)}
            >
              {t('deleteAccount')}
            </Button>
            <div className="omnimux-social-row">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  runAction(() =>
                    api.updateAccount(account.id, {
                      status: account.status === 'archived' ? 'active' : 'archived',
                    }),
                  )
                }
              >
                {account.status === 'archived' ? t('restoreAccount') : t('archiveAccount')}
              </Button>
              {account.profileRunning && account.profileId && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => runAction(() => api.stopAccountBrowser(account.id))}
                >
                  {t('stopBrowser')}
                </Button>
              )}
              <Button
                variant="primary"
                size="sm"
                disabled={busy || !account.profileId}
                onClick={() => runAction(() => api.launchAccountBrowser(account.id))}
              >
                {t('openBrowser')}
              </Button>
            </div>
          </div>
        }
      >
        <div className="omnimux-social-drawer-section">
          <div className="omnimux-social-card-head">
            <div className="omnimux-social-card-title">
              <PlatformGlyph platform={account.platform} size={16} />
              <span>{account.handle}</span>
              <span className="omnimux-social-muted-tag">{plat.label}</span>
            </div>
            {cons.level === 'pass' ? (
              <span className="omnimux-social-muted-tag">{`${consistencyLabel(cons.level, t)} ${cons.score}`}</span>
            ) : (
              <Badge variant={consistencyVariant(cons.level)}>
                {`${consistencyLabel(cons.level, t)} ${cons.score}`}
              </Badge>
            )}
          </div>
          {account.group && account.group !== 'default' && (
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('colGroup')}</span>
              <span className="omnimux-social-kv-v">{account.group}</span>
            </div>
          )}
        </div>

        <div className="omnimux-social-drawer-section">
          <div className="omnimux-social-card-head">
            <h3 className="omnimux-social-section-title">{t('inspectorSectionBasic')}</h3>
            <Button
              variant="secondary"
              size="xs"
              disabled={busy || !basicDirty}
              onClick={() =>
                runAction(() =>
                  api.updateAccount(account.id, {
                    displayName: nextDisplayName,
                    group: nextGroup,
                    notes,
                  }),
                )
              }
            >
              {t('save')}
            </Button>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('fieldDisplayName')}</label>
            <InputField
              value={displayName}
              disabled={busy}
              onChange={(e) => setDisplayName(e.target.value)}
              aria-label={t('fieldDisplayName')}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('fieldGroup')}</label>
            <InputField
              value={group}
              disabled={busy}
              placeholder="default"
              onChange={(e) => setGroup(e.target.value)}
              aria-label={t('fieldGroup')}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('fieldNotes')}</label>
            <InputField
              value={notes}
              disabled={busy}
              placeholder={t('notesPlaceholder')}
              onChange={(e) => setNotes(e.target.value)}
              aria-label={t('fieldNotes')}
            />
          </div>
        </div>

        <div className="omnimux-social-drawer-section">
          <h3 className="omnimux-social-section-title">{t('inspectorSectionEnv')}</h3>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('colProfile')}</label>
            <div className="omnimux-social-list-row">
              <div className="omnimux-social-row">
                <span className={account.profileId ? 'omnimux-social-card-title' : 'omnimux-social-subline'}>
                  {account.profileId ? (account.profileName || account.profileId) : t('envStatusUnassigned')}
                </span>
                {personaLabel && (
                  <span className="omnimux-social-acc-meta-pill">{personaLabel}</span>
                )}
              </div>
              {account.profileId ? (
                <CopyButton
                  text={account.profileId}
                  label=""
                  copiedLabel=""
                  errorLabel=""
                  size="xs"
                  variant="ghost"
                  staticScale
                  aria-label={t('copyProfileId')}
                  title={t('copyProfileId')}
                />
              ) : (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={busy}
                  onClick={() =>
                    runAction(() =>
                      api.updateAccount(account.id, {
                        action: 'bind_profile',
                        createProfile: true,
                      }),
                    )
                  }
                >
                  {t('bindProfile')}
                </Button>
              )}
            </div>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('colProxy')}</label>
            <DropdownSelect
              value={account.proxyId || 'none'}
              options={proxyOptions}
              disabled={busy}
              onChange={(val) =>
                runAction(() => api.updateAccount(account.id, { proxyId: val === 'none' ? null : val }))
              }
              aria-label={t('colProxy')}
            />
          </div>
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => runAction(() => api.probeAccountLogin(account.id))}
            >
              {t('probeLogin')}
            </Button>
            {loginWatcher.active ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void loginWatcher.cancel()}
              >
                {t('cancelLogin')}
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                loading={loginWatcher.starting}
                disabled={busy}
                onClick={() =>
                  void loginWatcher.start({
                    accountId: account.id,
                    forceReauth: true,
                    autoClose: true,
                  })
                }
              >
                {t('reloginClearCookies')}
              </Button>
            )}
          </div>
          {loginWatcher.session && (
            <>
              <div className="omnimux-social-list-row">
                <span className="omnimux-social-subline">
                  {loginWatcher.session.account?.handle || account.handle}
                </span>
                <Badge variant={loginBadgeVariant(loginWatcher.session.status)}>
                  {t(LOGIN_STATUS_KEYS[loginWatcher.session.status] || 'loginStateWaiting')}
                </Badge>
              </div>
              {loginWatcher.session.reason &&
                ['blocked', 'timeout', 'error'].includes(loginWatcher.session.status) && (
                <div
                  className="omnimux-social-notice"
                  data-tone={loginWatcher.session.status === 'error' ? 'error' : undefined}
                  role={loginWatcher.session.status === 'error' ? 'alert' : 'status'}
                >
                  <span>{loginWatcher.session.reason}</span>
                </div>
              )}
            </>
          )}
        </div>

        <div className="omnimux-social-drawer-section">
          <div className="omnimux-social-card-head">
            <h3 className="omnimux-social-section-title">{t('inspectorSectionConsistency')}</h3>
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => runAction(() => api.checkAccountConsistency(account.id))}
            >
              {t('runConsistency')}
            </Button>
          </div>
          <div className="omnimux-social-item-list">
            {(cons.checks || []).map((chk) => (
              <div key={chk.id} className="omnimux-social-check-item">
                <span>{chk.message}</span>
                <Badge variant={consistencyVariant(chk.level)}>{consistencyLabel(chk.level, t)}</Badge>
              </div>
            ))}
          </div>
        </div>

        <div className="omnimux-social-drawer-section">
          <h3 className="omnimux-social-section-title">{t('inspectorSectionSecurity')}</h3>
          <div className="omnimux-social-toolbar-row">
            <span className="omnimux-social-field-label">{t('agentUsableOn')}</span>
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-switch"
              role="switch"
              aria-checked={Boolean(account.agent_usable)}
              aria-label={t('agentUsableOn')}
              data-drawer-agent-toggle={account.id}
              disabled={busy}
              onClick={() => runAction(() => api.setAgentUsable(account.id, !account.agent_usable))}
            >
              <span className="omnimux-social-switch-thumb" />
            </Button>
          </div>
        </div>
      </Drawer>

      <ConfirmModal
        open={confirmDeleteOpen}
        onClose={() => setConfirmDeleteOpen(false)}
        title={t('confirmDeleteAccountTitle')}
        message={t('confirmDeleteAccountDesc')}
        confirmVariant="danger"
        confirmLabel={t('deleteAccount')}
        cancelLabel={t('cancel')}
        confirmLoading={busy}
        onConfirm={() => {
          setConfirmDeleteOpen(false)
          void runAction(async () => {
            const res = await api.deleteAccount(account.id, true)
            if (['failed', 'trashed_only'].includes(res?.profileCleanup?.status)) {
              onNotify?.(t('deleteProfileCleanupWarn'), true)
            }
          }, { closeOnSuccess: true })
        }}
      />
    </>
  )
}
