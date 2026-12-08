import { useEffect, useId, useState } from 'react'
import { Badge, Button, DropdownSelect, InputField, ModalDialog, Tabs } from 'dsh-ui-kit'
import { formatProxyOptionLabel, resolvePlatformInfo, SOCIAL_PLATFORMS } from './platforms.js'
import { LOGIN_STATUS_KEYS, loginBadgeVariant, useLoginSession } from './use-login-session.js'

export function AddAccountModal({
  open,
  onClose,
  onSubmit,
  onLoggedIn,
  onNotify,
  proxies,
  t,
  submitting,
  loginPollIntervalMs = 900,
}) {
  const baseId = useId()
  const [mode, setMode] = useState('login')
  const [platform, setPlatform] = useState('tiktok')
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [group, setGroup] = useState('')
  const [proxyId, setProxyId] = useState('none')
  const [closeWarn, setCloseWarn] = useState(false)
  const [cancellingLogin, setCancellingLogin] = useState(false)

  const loginWatcher = useLoginSession({
    pollIntervalMs: loginPollIntervalMs,
    onCompleted: (session) => {
      setCloseWarn(false)
      onLoggedIn?.(session)
    },
    onError: (msg) => {
      onNotify?.(msg, true)
    },
  })

  const loginBusy = Boolean(loginWatcher.starting || loginWatcher.active)

  useEffect(() => {
    if (!loginBusy) {
      setCloseWarn(false)
    }
  }, [loginBusy])

  useEffect(() => {
    if (open) {
      setMode('login')
      setPlatform('tiktok')
      setHandle('')
      setDisplayName('')
      setGroup('')
      setProxyId('none')
      setCloseWarn(false)
      setCancellingLogin(false)
      loginWatcher.reset()
    } else {
      setCloseWarn(false)
      setCancellingLogin(false)
      loginWatcher.reset({ cancelActive: true })
    }
  }, [open])

  const platformOptions = SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))
  const proxyOptions = [
    { value: 'none', label: t('unassigned') },
    ...proxies.map((px) => ({ value: px.id, label: formatProxyOptionLabel(px) })),
  ]

  const canSaveManual = handle.trim().length > 0 && !submitting

  const handleClose = () => {
    if (submitting) return
    if (loginBusy) {
      setCloseWarn(true)
      onNotify?.(t('loginActiveCloseWarn'), true)
      return
    }
    setCloseWarn(false)
    loginWatcher.reset({ cancelActive: true })
    onClose?.()
  }

  const handleCancelLogin = async () => {
    setCancellingLogin(true)
    setCloseWarn(false)
    try {
      await loginWatcher.cancel()
    } finally {
      setCancellingLogin(false)
    }
  }

  const handleSaveManual = () => {
    if (!canSaveManual) return
    onSubmit({
      platform,
      handle: handle.trim(),
      displayName: displayName.trim() || handle.trim(),
      group: group.trim() || 'default',
      proxyId: proxyId !== 'none' ? proxyId : null,
    })
  }

  const handleStartLogin = () => {
    setCloseWarn(false)
    void loginWatcher.start({
      platform,
      group: group.trim() || 'default',
      proxyId: proxyId !== 'none' ? proxyId : null,
      autoClose: true,
    })
  }

  const loginSession = loginWatcher.session
  const statusKey = loginSession ? LOGIN_STATUS_KEYS[loginSession.status] || 'loginStateWaiting' : null
  const showInlineReason = Boolean(
    loginSession?.reason && ['blocked', 'timeout', 'error'].includes(loginSession.status),
  )

  return (
    <ModalDialog
      open={open}
      onClose={handleClose}
      title={t('modalAddAccountTitle')}
      footer={
        <div className="omnimux-social-row">
          <Button variant="secondary" disabled={submitting} onClick={handleClose}>
            {t('cancel')}
          </Button>
          {mode === 'manual' ? (
            <Button variant="primary" loading={submitting} disabled={!canSaveManual} onClick={handleSaveManual}>
              {t('submitAdd')}
            </Button>
          ) : loginWatcher.active ? (
            <Button variant="outline" loading={cancellingLogin} onClick={() => void handleCancelLogin()}>
              {t('cancelLogin')}
            </Button>
          ) : (
            <Button variant="primary" loading={loginWatcher.starting} onClick={handleStartLogin}>
              {t('startLogin')}
            </Button>
          )}
        </div>
      }
    >
      <div className="omnimux-social-kv-list">
        <Tabs
          items={[
            { id: 'login', label: t('tabLoginImport') },
            { id: 'manual', label: t('tabManualCreate'), disabled: loginBusy },
          ]}
          activeId={mode}
          onChange={(next) => {
            if (loginBusy || submitting) {
              if (loginBusy) setCloseWarn(true)
              return
            }
            setMode(next)
          }}
        />

        {closeWarn && loginBusy && (
          <div className="omnimux-social-notice" role="alert">
            <span>{t('loginActiveCloseWarn')}</span>
          </div>
        )}

        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label" htmlFor={`${baseId}-platform`}>{t('fieldPlatform')}</label>
          <DropdownSelect
            id={`${baseId}-platform`}
            value={platform}
            options={platformOptions}
            disabled={loginBusy || submitting}
            onChange={setPlatform}
            aria-label={t('fieldPlatform')}
          />
        </div>

        {mode === 'manual' && (
          <>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-handle`}>{t('fieldHandle')}</label>
              <InputField
                id={`${baseId}-handle`}
                value={handle}
                disabled={submitting}
                placeholder="@brand_account"
                onChange={(e) => setHandle(e.target.value)}
                aria-label={t('fieldHandle')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-display-name`}>{t('fieldDisplayName')}</label>
              <InputField
                id={`${baseId}-display-name`}
                value={displayName}
                disabled={submitting}
                placeholder="@brand_account"
                onChange={(e) => setDisplayName(e.target.value)}
                aria-label={t('fieldDisplayName')}
              />
            </div>
          </>
        )}

        {mode === 'login' && (
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-login-proxy`}>{t('fieldProxy')}</label>
            <DropdownSelect
              id={`${baseId}-login-proxy`}
              value={proxyId}
              options={proxyOptions}
              disabled={loginBusy}
              onChange={setProxyId}
              aria-label={t('fieldProxy')}
            />
          </div>
        )}

        <details className="omnimux-social-disclosure">
          <summary>{t('addAccountMoreOptions')}</summary>
          <div className="omnimux-social-disclosure-body">
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-group`}>{t('fieldGroup')}</label>
              <InputField
                id={`${baseId}-group`}
                value={group}
                disabled={loginBusy || submitting}
                placeholder={t('envDefaultGroupName')}
                onChange={(e) => setGroup(e.target.value)}
                aria-label={t('fieldGroup')}
              />
            </div>
            {mode === 'manual' && (
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-manual-proxy`}>{t('fieldProxy')}</label>
                <DropdownSelect
                  id={`${baseId}-manual-proxy`}
                  value={proxyId}
                  options={proxyOptions}
                  disabled={submitting}
                  onChange={setProxyId}
                  aria-label={t('fieldProxy')}
                />
              </div>
            )}
          </div>
        </details>

        {mode === 'login' && loginSession && (
          <>
            <div className="omnimux-social-list-row">
              <span className="omnimux-social-subline">
                {loginSession.account?.handle || resolvePlatformInfo(loginSession.platform || platform).label}
              </span>
              <Badge variant={loginBadgeVariant(loginSession.status)}>
                {t(statusKey)}
              </Badge>
            </div>
            {showInlineReason && (
              <div
                className="omnimux-social-notice"
                data-tone={loginSession.status === 'error' ? 'error' : undefined}
                role={loginSession.status === 'error' ? 'alert' : 'status'}
              >
                <span>{loginSession.reason}</span>
              </div>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  )
}
