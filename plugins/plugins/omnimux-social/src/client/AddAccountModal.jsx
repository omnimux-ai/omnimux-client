import { useEffect, useState } from 'react'
import { Badge, Button, DropdownSelect, InputField, ModalDialog, Tabs } from 'dsh-ui-kit'
import { SOCIAL_PLATFORMS } from './platforms.js'
import { LOGIN_STATUS_KEYS, loginBadgeVariant, useLoginSession } from './use-login-session.js'

export function AddAccountModal({
  open,
  onClose,
  onSubmit,
  onLoggedIn,
  onNotify,
  profiles,
  proxies,
  t,
  submitting,
}) {
  const [mode, setMode] = useState('login')
  const [platform, setPlatform] = useState('tiktok')
  const [handle, setHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [group, setGroup] = useState('default')
  const [profileId, setProfileId] = useState('none')
  const [proxyId, setProxyId] = useState('none')

  const loginWatcher = useLoginSession({
    onCompleted: (session) => {
      onLoggedIn?.(session)
    },
    onError: (msg) => {
      onNotify?.(msg, true)
    },
  })

  useEffect(() => {
    if (open) {
      setMode('login')
      setPlatform('tiktok')
      setHandle('')
      setDisplayName('')
      setGroup('default')
      setProfileId('none')
      setProxyId('none')
      loginWatcher.reset()
    } else {
      loginWatcher.reset()
    }
  }, [open])

  const platformOptions = SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label }))
  const profileOptions = [
    { value: 'none', label: t('unassigned') },
    ...profiles.map((p) => ({ value: p.id, label: p.name || p.id })),
  ]
  const proxyOptions = [
    { value: 'none', label: t('unassigned') },
    ...proxies.map((px) => ({ value: px.id, label: `${px.name || px.host}:${px.port}` })),
  ]

  const canSaveManual = handle.trim().length > 0 && !submitting

  const handleClose = () => {
    if (loginWatcher.active) {
      void loginWatcher.cancel()
    }
    onClose?.()
  }

  const handleSaveManual = () => {
    if (!canSaveManual) return
    onSubmit({
      platform,
      handle: handle.trim(),
      displayName: displayName.trim() || handle.trim(),
      group: group.trim() || 'default',
      profileId: profileId !== 'none' ? profileId : null,
      proxyId: proxyId !== 'none' ? proxyId : null,
    })
  }

  const handleStartLogin = () => {
    void loginWatcher.start({
      platform,
      group: group.trim() || 'default',
      profileId: profileId !== 'none' ? profileId : null,
      proxyId: proxyId !== 'none' ? proxyId : null,
      autoClose: true,
    })
  }

  const statusKey = loginWatcher.session ? LOGIN_STATUS_KEYS[loginWatcher.session.status] || 'loginStateWaiting' : null

  return (
    <ModalDialog
      open={open}
      onClose={handleClose}
      title={t('modalAddAccountTitle')}
      footer={
        <div className="omnimux-social-row">
          <Button variant="secondary" onClick={handleClose}>
            {t('cancel')}
          </Button>
          {mode === 'manual' ? (
            <Button variant="primary" loading={submitting} disabled={!canSaveManual} onClick={handleSaveManual}>
              {t('submitAdd')}
            </Button>
          ) : loginWatcher.active ? (
            <Button variant="outline" onClick={() => void loginWatcher.cancel()}>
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
            { id: 'manual', label: t('tabManualCreate') },
          ]}
          activeId={mode}
          onChange={setMode}
        />

        <div className="omnimux-social-field-group">
          <label className="omnimux-social-field-label">{t('fieldPlatform')}</label>
          <DropdownSelect
            value={platform}
            options={platformOptions}
            onChange={setPlatform}
            aria-label={t('fieldPlatform')}
          />
        </div>

        {mode === 'manual' && (
          <>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label">{t('fieldHandle')}</label>
              <InputField
                value={handle}
                placeholder="@brand_account"
                onChange={(e) => setHandle(e.target.value)}
                aria-label={t('fieldHandle')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label">{t('fieldDisplayName')}</label>
              <InputField
                value={displayName}
                placeholder="@brand_account"
                onChange={(e) => setDisplayName(e.target.value)}
                aria-label={t('fieldDisplayName')}
              />
            </div>
          </>
        )}

        {mode === 'login' && (
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('fieldProxy')}</label>
            <DropdownSelect
              value={proxyId}
              options={proxyOptions}
              onChange={setProxyId}
              aria-label={t('fieldProxy')}
            />
          </div>
        )}

        <details className="omnimux-social-disclosure">
          <summary>{t('addAccountMoreOptions')}</summary>
          <div className="omnimux-social-disclosure-body">
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label">{t('fieldGroup')}</label>
              <InputField
                value={group}
                placeholder="default"
                onChange={(e) => setGroup(e.target.value)}
                aria-label={t('fieldGroup')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label">{t('fieldProfile')}</label>
              <DropdownSelect
                value={profileId}
                options={profileOptions}
                onChange={setProfileId}
                aria-label={t('fieldProfile')}
              />
            </div>
            {mode === 'manual' && (
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label">{t('fieldProxy')}</label>
                <DropdownSelect
                  value={proxyId}
                  options={proxyOptions}
                  onChange={setProxyId}
                  aria-label={t('fieldProxy')}
                />
              </div>
            )}
          </div>
        </details>

        {mode === 'login' && loginWatcher.session && (
          <div className="omnimux-social-list-row">
            <span className="omnimux-social-subline">
              {loginWatcher.session.account?.handle || loginWatcher.session.profileId}
            </span>
            <Badge variant={loginBadgeVariant(loginWatcher.session.status)}>
              {t(statusKey)}
            </Badge>
          </div>
        )}
      </div>
    </ModalDialog>
  )
}
