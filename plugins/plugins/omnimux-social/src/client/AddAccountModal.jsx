import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Badge, Button, DropdownSelect, InputField, ModalDialog, Tabs } from 'dsh-ui-kit'
import { CloudIcon, PhoneDeviceIcon } from './icons.jsx'
import { LocalDeviceConnectModal } from './LocalDeviceConnectModal.jsx'
import { buildPlatformSelectOptions, formatProxyOptionLabel, resolvePlatformInfo } from './platforms.js'
import { LOGIN_STATUS_KEYS, loginBadgeVariant, useLoginSession } from './use-login-session.js'

export function AddAccountModal({
  open,
  onClose,
  onSubmit,
  onLoggedIn,
  onNotify,
  proxies = [],
  devices = [],
  accounts = [],
  deviceToolchain = null,
  onReloadDevices,
  onOpenDeviceScreen,
  t,
  submitting,
  loginPollIntervalMs = 900,
}) {
  const baseId = useId()
  const [mode, setMode] = useState('login')
  const [runtimeKind, setRuntimeKind] = useState('browser')
  const [deviceId, setDeviceId] = useState('')
  const [connectModalOpen, setConnectModalOpen] = useState(false)
  const [platform, setPlatform] = useState('tiktok')
  const [handle, setHandle] = useState('')
  const [confirmHandle, setConfirmHandle] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [group, setGroup] = useState('')
  const [proxyId, setProxyId] = useState('none')
  const [closeWarn, setCloseWarn] = useState(false)
  const [cancellingLogin, setCancellingLogin] = useState(false)
  const [busyConflict, setBusyConflict] = useState(null)

  const loginWatcher = useLoginSession({
    pollIntervalMs: loginPollIntervalMs,
    onCompleted: (session) => {
      setCloseWarn(false)
      setBusyConflict(null)
      onLoggedIn?.(session)
    },
    onError: (msg, err) => {
      if (err?.code === 'device-busy' && err?.details) {
        setBusyConflict(err.details)
        return
      }
      onNotify?.(msg, true)
    },
  })

  const activeDeviceLoginIdRef = useRef(null)
  const loginSession = loginWatcher.session
  const loginBusy = Boolean(loginWatcher.starting || loginWatcher.active)

  useEffect(() => {
    if (!loginBusy) {
      setCloseWarn(false)
    }
  }, [loginBusy])

  useEffect(() => {
    if (open) {
      setMode('login')
      setRuntimeKind('browser')
      setDeviceId(devices[0]?.id || '')
      setConnectModalOpen(false)
      setPlatform('tiktok')
      setHandle('')
      setConfirmHandle('')
      setDisplayName('')
      setGroup('')
      setProxyId('none')
      setCloseWarn(false)
      setCancellingLogin(false)
      setBusyConflict(null)
      loginWatcher.reset()
    } else {
      setConnectModalOpen(false)
      setCloseWarn(false)
      setCancellingLogin(false)
      setBusyConflict(null)
      loginWatcher.reset({ cancelActive: true })
    }
  }, [open])

  useEffect(() => {
    if (runtimeKind === 'device' && !deviceId && devices.length > 0) {
      setDeviceId(devices[0].id)
    }
  }, [runtimeKind, deviceId, devices])

  const platformOptions = buildPlatformSelectOptions()
  const proxyOptions = [
    { value: 'none', label: t('unassigned') },
    ...proxies.map((px) => ({ value: px.id, label: formatProxyOptionLabel(px) })),
  ]
  const deviceOptions = devices.length > 0
    ? devices.map((d) => ({
        value: d.id,
        label: `${d.name || d.model || d.id} (${d.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')})`,
      }))
    : [{ value: '', label: t('deviceNoneConnected') }]

  const selectedDevice = useMemo(
    () => devices.find((d) => d.id === deviceId) || null,
    [devices, deviceId],
  )
  const boundOnDevice = useMemo(
    () => (deviceId ? accounts.filter((a) => a.runtimeKind === 'device' && a.deviceId === deviceId) : []),
    [accounts, deviceId],
  )
  const samePlatformAccount = useMemo(
    () => boundOnDevice.find((a) => a.platform === platform) || null,
    [boundOnDevice, platform],
  )

  const canSaveManual =
    handle.trim().length > 0 &&
    !submitting &&
    (runtimeKind === 'browser' || Boolean(deviceId))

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
    setBusyConflict(null)
    try {
      await loginWatcher.cancel()
    } finally {
      setCancellingLogin(false)
    }
  }

  const handleSaveManual = () => {
    if (!canSaveManual) return
    if (runtimeKind === 'device') {
      onSubmit({
        runtimeKind: 'device',
        deviceId,
        platform,
        handle: handle.trim(),
        displayName: displayName.trim() || handle.trim(),
        group: group.trim() || 'default',
      })
      return
    }
    onSubmit({
      platform,
      handle: handle.trim(),
      displayName: displayName.trim() || handle.trim(),
      group: group.trim() || 'default',
      proxyId: proxyId !== 'none' ? proxyId : null,
    })
  }

  const startDeviceOrBrowserLogin = async (forceSwitch = false) => {
    setCloseWarn(false)
    setBusyConflict(null)
    if (runtimeKind === 'device') {
      if (!deviceId) {
        setConnectModalOpen(true)
        return
      }
      const started = await loginWatcher.start({
        runtimeKind: 'device',
        deviceId,
        platform,
        group: group.trim() || 'default',
        forceSwitch,
      })
      if (started?.status === 'waiting_device_login' && onOpenDeviceScreen && selectedDevice) {
        activeDeviceLoginIdRef.current = started.id
        onOpenDeviceScreen({
          device: selectedDevice,
          loginSession: started,
          loginConfirming: false,
          onConfirmLogin: (payload) => loginWatcher.confirmDevice(payload),
          onCancelLogin: async () => {
            await handleCancelLogin()
            onOpenDeviceScreen(null)
          },
        })
      }
      return
    }
    void loginWatcher.start({
      platform,
      group: group.trim() || 'default',
      proxyId: proxyId !== 'none' ? proxyId : null,
      autoClose: true,
    })
  }

  const handleConfirmDeviceLogin = async () => {
    if (!confirmHandle.trim()) return
    await loginWatcher.confirmDevice({
      handle: confirmHandle.trim(),
      displayName: displayName.trim() || confirmHandle.trim(),
    })
  }

  useEffect(() => {
    if (!open || !onOpenDeviceScreen) {
      if (onOpenDeviceScreen && activeDeviceLoginIdRef.current) {
        const trackedId = activeDeviceLoginIdRef.current
        activeDeviceLoginIdRef.current = null
        onOpenDeviceScreen((prev) => (prev?.loginSession?.id === trackedId ? null : prev))
      }
      return
    }
    if (loginSession?.status === 'waiting_device_login') {
      activeDeviceLoginIdRef.current = loginSession.id
      onOpenDeviceScreen((prev) =>
        prev?.loginSession?.id === loginSession.id
          ? {
              ...prev,
              loginSession,
              loginConfirming: loginWatcher.confirming,
              onConfirmLogin: (payload) => loginWatcher.confirmDevice(payload),
              onCancelLogin: async () => {
                await handleCancelLogin()
                onOpenDeviceScreen(null)
              },
            }
          : prev,
      )
    } else if (activeDeviceLoginIdRef.current) {
      const trackedId = activeDeviceLoginIdRef.current
      activeDeviceLoginIdRef.current = null
      onOpenDeviceScreen((prev) => (prev?.loginSession?.id === trackedId ? null : prev))
    }
  }, [open, loginSession, loginWatcher.confirming, onOpenDeviceScreen])

  const isWaitingDeviceLogin = loginSession?.status === 'waiting_device_login'
  const statusKey = loginSession ? LOGIN_STATUS_KEYS[loginSession.status] || 'loginStateWaiting' : null
  const showInlineReason = Boolean(
    loginSession?.reason && ['blocked', 'timeout', 'error'].includes(loginSession.status),
  )

  return (
    <>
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
            ) : isWaitingDeviceLogin ? (
              <>
                <Button variant="outline" loading={cancellingLogin} disabled={loginWatcher.confirming} onClick={() => void handleCancelLogin()}>
                  {t('cancelLogin')}
                </Button>
                <Button
                  variant="primary"
                  loading={loginWatcher.confirming}
                  disabled={!confirmHandle.trim()}
                  onClick={() => void handleConfirmDeviceLogin()}
                >
                  {t('deviceLoginConfirmBtn')}
                </Button>
              </>
            ) : loginWatcher.active ? (
              <Button variant="outline" loading={cancellingLogin} onClick={() => void handleCancelLogin()}>
                {t('cancelLogin')}
              </Button>
            ) : (
              <Button
                variant="primary"
                loading={loginWatcher.starting}
                disabled={runtimeKind === 'device' && !deviceId}
                onClick={() => void startDeviceOrBrowserLogin(false)}
              >
                {runtimeKind === 'device' ? t('deviceLoginStartBtn') : t('startLogin')}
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
            <span className="omnimux-social-field-label">{t('fieldRuntimeEnv')}</span>
            <div className="omnimux-social-seg-group" role="group" aria-label={t('fieldRuntimeEnv')}>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn"
                data-active={runtimeKind === 'browser' ? 'true' : 'false'}
                aria-pressed={runtimeKind === 'browser'}
                disabled={loginBusy || submitting}
                onClick={() => {
                  setRuntimeKind('browser')
                  setBusyConflict(null)
                }}
              >
                {t('runtimeBrowser')}
              </Button>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-seg-btn"
                data-active={runtimeKind === 'device' ? 'true' : 'false'}
                aria-pressed={runtimeKind === 'device'}
                disabled={loginBusy || submitting}
                onClick={() => {
                  setRuntimeKind('device')
                  setBusyConflict(null)
                }}
              >
                {t('runtimeDevice')}
              </Button>
            </div>
          </div>

          {runtimeKind === 'device' && (
            <>
              <div className="omnimux-social-runtime-provider-row">
                <Button
                  variant="ghost"
                  size="sm"
                  staticScale
                  className="omnimux-social-provider-pill"
                  data-active="true"
                  aria-pressed="true"
                  disabled={loginBusy || submitting}
                >
                  <span className="omnimux-social-provider-pill-main">
                    <PhoneDeviceIcon size={14} />
                    <span>{t('deviceProviderLocal')}</span>
                  </span>
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  staticScale
                  className="omnimux-social-provider-pill"
                  disabled
                  aria-disabled="true"
                >
                  <span className="omnimux-social-provider-pill-main">
                    <CloudIcon size={14} />
                    <span>{t('deviceProviderCloud')}</span>
                  </span>
                </Button>
              </div>

              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-device`}>{t('fieldDevice')}</label>
                <div className="omnimux-social-device-pick-row">
                  <DropdownSelect
                    id={`${baseId}-device`}
                    value={deviceId}
                    options={deviceOptions}
                    disabled={loginBusy || submitting || devices.length === 0}
                    onChange={(val) => {
                      setDeviceId(val)
                      setBusyConflict(null)
                    }}
                    aria-label={t('fieldDevice')}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={loginBusy || submitting}
                    onClick={() => setConnectModalOpen(true)}
                  >
                    {t('deviceConnectBtn')}
                  </Button>
                </div>
              </div>

              {boundOnDevice.length > 0 && (
                <div className="omnimux-social-notice" data-tone="info">
                  <span>{t('deviceAddAccountWarn').replace('{n}', String(boundOnDevice.length))}</span>
                </div>
              )}

              {samePlatformAccount && (
                <div className="omnimux-social-notice" role="status">
                  <span>
                    {t('deviceSamePlatformWarn').replace(
                      '{name}',
                      samePlatformAccount.displayName || samePlatformAccount.handle,
                    )}
                  </span>
                </div>
              )}
            </>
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
              {runtimeKind === 'device' && (
                <div className="omnimux-social-notice" data-tone="info">
                  <span>{t('deviceManualCreateHint')}</span>
                </div>
              )}
            </>
          )}

          {mode === 'login' && runtimeKind === 'browser' && (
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

          {mode === 'login' && runtimeKind === 'device' && !loginSession && (
            <div className="omnimux-social-notice" data-tone="info">
              <span>{t('deviceLoginLaunchHint')}</span>
            </div>
          )}

          {busyConflict && (
            <div className="omnimux-social-notice" role="alert">
              <div className="omnimux-social-notice-col">
                <span>
                  {t('deviceForceSwitchDesc').replace(
                    '{name}',
                    busyConflict.currentAccountId || busyConflict.purpose || t('deviceStatusBusy'),
                  )}
                </span>
              </div>
              {busyConflict.canForceSwitch && (
                <Button variant="primary" size="xs" onClick={() => void startDeviceOrBrowserLogin(true)}>
                  {t('deviceForceSwitchBtn')}
                </Button>
              )}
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
              {mode === 'manual' && runtimeKind === 'browser' && (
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
              {isWaitingDeviceLogin && (
                <div className="omnimux-social-device-panel">
                  <div className="omnimux-social-field-group">
                    <label className="omnimux-social-field-label" htmlFor={`${baseId}-confirm-handle`}>
                      {t('fieldHandle')}
                    </label>
                    <InputField
                      id={`${baseId}-confirm-handle`}
                      value={confirmHandle}
                      disabled={loginWatcher.confirming}
                      placeholder={t('deviceLoginConfirmHandlePlaceholder')}
                      onChange={(e) => setConfirmHandle(e.target.value)}
                      aria-label={t('fieldHandle')}
                    />
                  </div>
                  {onOpenDeviceScreen && selectedDevice && (
                    <div className="omnimux-social-row">
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          activeDeviceLoginIdRef.current = loginSession.id
                          onOpenDeviceScreen({
                            device: selectedDevice,
                            loginSession,
                            loginConfirming: loginWatcher.confirming,
                            onConfirmLogin: (payload) => loginWatcher.confirmDevice(payload),
                            onCancelLogin: async () => {
                              await handleCancelLogin()
                              onOpenDeviceScreen(null)
                            },
                          })
                        }}
                      >
                        {t('deviceOpenScreenBtn')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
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

      <LocalDeviceConnectModal
        open={connectModalOpen}
        onClose={() => setConnectModalOpen(false)}
        toolchain={deviceToolchain}
        onNotify={onNotify}
        onConnected={async (res) => {
          if (res?.device?.id) setDeviceId(res.device.id)
          await onReloadDevices?.()
        }}
        t={t}
      />
    </>
  )
}
