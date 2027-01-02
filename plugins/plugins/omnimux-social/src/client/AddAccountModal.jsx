import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Badge, Button, DropdownSelect, InputField, ModalDialog, Tabs } from 'dsh-ui-kit'
import { api } from './api.js'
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
  localMatrixEnabled = true,
  officialSignedIn = true,
  initialRuntimeKind = 'browser',
  initialDeviceId = '',
  onReloadDevices,
  onOpenDeviceScreen,
  onOfficialConnected,
  t,
  submitting,
  loginPollIntervalMs = 900,
}) {
  const baseId = useId()
  const [mode, setMode] = useState('login')
  const [runtimeKind, setRuntimeKind] = useState(() => (!localMatrixEnabled ? 'official_api' : 'browser'))
  const [officialStarting, setOfficialStarting] = useState(false)
  const [officialWaiting, setOfficialWaiting] = useState(false)
  const [officialChecking, setOfficialChecking] = useState(false)
  const [officialAuthUrl, setOfficialAuthUrl] = useState('')
  const [officialError, setOfficialError] = useState('')
  const officialBaselineStatesRef = useRef(new Map())
  const officialPollRef = useRef(null)
  const officialPollEpochRef = useRef(0)
  const officialCheckInFlightRef = useRef(false)
  const mountedRef = useRef(true)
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
      setRuntimeKind(!localMatrixEnabled ? 'official_api' : (initialRuntimeKind === 'device' ? 'device' : initialRuntimeKind === 'official_api' ? 'official_api' : 'browser'))
      setDeviceId(initialDeviceId || devices[0]?.id || '')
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
      setOfficialStarting(false)
      setOfficialWaiting(false)
      setOfficialChecking(false)
      setOfficialAuthUrl('')
      setOfficialError('')
      loginWatcher.reset()
    } else {
      stopOfficialPoll()
      setConnectModalOpen(false)
      setCloseWarn(false)
      setCancellingLogin(false)
      setBusyConflict(null)
      setOfficialWaiting(false)
      loginWatcher.reset({ cancelActive: true })
    }
  }, [open, localMatrixEnabled])

  const stopOfficialPoll = () => {
    officialPollEpochRef.current += 1
    if (officialPollRef.current) {
      clearTimeout(officialPollRef.current)
      officialPollRef.current = null
    }
  }

  const checkOfficialAuthorized = async (expectedEpoch = officialPollEpochRef.current) => {
    if (officialCheckInFlightRef.current || !mountedRef.current || expectedEpoch !== officialPollEpochRef.current) {
      return false
    }
    officialCheckInFlightRef.current = true
    setOfficialChecking(true)
    try {
      const res = await api.refreshOfficialAccounts()
      if (!mountedRef.current || expectedEpoch !== officialPollEpochRef.current) return false
      const list = Array.isArray(res?.accounts) ? res.accounts : []
      const baseline = officialBaselineStatesRef.current
      const matched = list.find((acc) => {
        if (!acc?.id) return false
        if (!baseline.has(acc.id)) return true
        return baseline.get(acc.id) !== 'logged_in' && acc.loginState === 'logged_in'
      })
      if (matched) {
        stopOfficialPoll()
        setOfficialWaiting(false)
        if (onOfficialConnected) await onOfficialConnected(matched)
        else onLoggedIn?.({ account: matched })
        return true
      }
      if (res?.error) setOfficialError(res.error)
      return false
    } catch (err) {
      if (mountedRef.current && expectedEpoch === officialPollEpochRef.current) {
        setOfficialError(err instanceof Error ? err.message : t('errorOperation'))
      }
      return false
    } finally {
      officialCheckInFlightRef.current = false
      if (mountedRef.current && expectedEpoch === officialPollEpochRef.current) {
        setOfficialChecking(false)
      }
    }
  }

  const scheduleOfficialPoll = (epoch) => {
    if (!mountedRef.current || epoch !== officialPollEpochRef.current) return
    officialPollRef.current = setTimeout(async () => {
      officialPollRef.current = null
      const done = await checkOfficialAuthorized(epoch)
      if (!done && mountedRef.current && epoch === officialPollEpochRef.current) {
        scheduleOfficialPoll(epoch)
      }
    }, 2500)
  }

  const handleStartOfficialOAuth = async () => {
    setOfficialStarting(true)
    setOfficialError('')
    const epoch = officialPollEpochRef.current
    try {
      const currentOfficial = (accounts || []).filter((a) => a?.runtimeKind === 'official_api')
      officialBaselineStatesRef.current = new Map(currentOfficial.map((a) => [a.id, a.loginState]))
      const res = await api.startOfficialConnect({ platform: 'tiktok' })
      if (!mountedRef.current || epoch !== officialPollEpochRef.current) return
      if (!res?.authUrl) throw new Error(t('errorOperation'))
      setOfficialAuthUrl(res.authUrl)
      setOfficialWaiting(true)
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(res.authUrl, '_blank', 'noopener,noreferrer')
      }
      stopOfficialPoll()
      scheduleOfficialPoll(officialPollEpochRef.current)
    } catch (err) {
      if (mountedRef.current && epoch === officialPollEpochRef.current) {
        setOfficialError(err instanceof Error ? err.message : t('errorOperation'))
      }
    } finally {
      if (mountedRef.current && epoch === officialPollEpochRef.current) {
        setOfficialStarting(false)
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopOfficialPoll()
    }
  }, [])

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
        label: `${d.name || d.model || d.id} (${d.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')})${d.maintenance ? ` (${t('deviceStatusMaintenance')})` : ''}`,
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
        title={runtimeKind === 'official_api' && !localMatrixEnabled ? t('officialOnboardingTitle') : t('modalAddAccountTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={submitting} onClick={handleClose}>
              {t('cancel')}
            </Button>
            {runtimeKind === 'official_api' ? (
              officialWaiting ? (
                <Button variant="primary" loading={officialChecking} onClick={() => void checkOfficialAuthorized()}>
                  {t('officialCheckDoneBtn')}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  loading={officialStarting}
                  disabled={!officialSignedIn}
                  data-official-connect-btn="true"
                  onClick={() => void handleStartOfficialOAuth()}
                >
                  {t('officialConnectBtn')}
                </Button>
              )
            ) : mode === 'manual' ? (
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
          {localMatrixEnabled && (
            <div className="omnimux-social-field-group">
              <span className="omnimux-social-field-label">{t('fieldRuntimeEnv')}</span>
              <div className="omnimux-social-seg-group" role="group" aria-label={t('fieldRuntimeEnv')}>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-seg-btn"
                  data-runtime-option="official_api"
                  data-active={runtimeKind === 'official_api' ? 'true' : 'false'}
                  aria-pressed={runtimeKind === 'official_api'}
                  disabled={loginBusy || submitting}
                  onClick={() => {
                    setRuntimeKind('official_api')
                    setBusyConflict(null)
                  }}
                >
                  {t('runtimeOfficialApi')}
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omnimux-social-seg-btn"
                  data-runtime-option="browser"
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
                  data-runtime-option="device"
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
          )}

          {runtimeKind === 'official_api' ? (
            <div className="omnimux-social-kv-list" data-official-connect-panel="true">
              <span className="omnimux-social-subline">{t('officialOnboardingDesc')}</span>
              <div className="omnimux-social-official-cap-row">
                <Badge variant="neutral">{t('officialCapDirectPost')}</Badge>
                <Badge variant="neutral">{t('officialCapInboxDraft')}</Badge>
                <Badge variant="neutral">{t('officialCapBasicProfile')}</Badge>
              </div>
              <span className="omnimux-social-official-attribution">{t('officialAttribution')}</span>
              {!officialSignedIn && (
                <div className="omnimux-social-notice" data-tone="warn" role="status">
                  <span>{t('ttSignInFirstHint')}</span>
                </div>
              )}
              {officialWaiting && (
                <div className="omnimux-social-notice" data-tone="info" role="status">
                  <span>{t('officialConnectingHint')}</span>
                  {officialAuthUrl && (
                    <a href={officialAuthUrl} target="_blank" rel="noopener noreferrer" className="omnimux-social-tt-link">
                      {t('officialConnectBtn')}
                    </a>
                  )}
                </div>
              )}
              {officialError && (
                <div className="omnimux-social-notice" data-tone="error" role="alert">
                  <span>{officialError}</span>
                </div>
              )}
            </div>
          ) : (
            <>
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

          {runtimeKind === 'device' && (
            <>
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

          {runtimeKind === 'device' && selectedDevice?.maintenance && (
            <div className="omnimux-social-notice" data-tone="warn">
              <span>
                {selectedDevice.maintenanceReason
                  ? `${t('deviceStatusMaintenance')}: ${selectedDevice.maintenanceReason}`
                  : t('deviceMaintenanceAddWarn')}
              </span>
            </div>
          )}

          {busyConflict && (
            <div className="omnimux-social-notice" role="alert">
              <div className="omnimux-social-notice-col">
                <span>
                  {t('deviceForceSwitchDesc').replace(
                    '{name}',
                    accounts.find((a) => a.id === busyConflict.currentAccountId)?.handle ||
                      t('deviceStatusBusy'),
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
            </>
          )}
        </div>
      </ModalDialog>

      <LocalDeviceConnectModal
        open={connectModalOpen}
        onClose={() => setConnectModalOpen(false)}
        toolchain={deviceToolchain}
        existingDevices={devices}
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
