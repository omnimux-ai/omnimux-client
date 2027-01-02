import { useEffect, useId, useRef, useState } from 'react'
import { Badge, Button, ConfirmModal, CopyButton, Drawer, DropdownSelect, InputField } from 'dsh-ui-kit'
import {
  consistencyBadgeVariant,
  consistencyLabel,
  formatPersonaLabel,
  loginBadgeVariant as accountLoginBadgeVariant,
  loginLabel,
} from './AccountCard.jsx'
import { api } from './api.js'
import { formatGroupLabel, formatProxyOptionLabel, PlatformBadge, resolvePlatformInfo } from './platforms.js'
import { LOGIN_STATUS_KEYS, loginBadgeVariant, useLoginSession } from './use-login-session.js'

export function AccountInspectorDrawer({
  account,
  proxies = [],
  devices = [],
  accounts = [],
  t,
  reloginRequest,
  onReloginHandled,
  onOpenDeviceScreen,
  onNavigateDevice,
  onLaunchAccount,
  onOfficialReconnect,
  onClose,
  onNotify,
  onChanged,
  loginPollIntervalMs = 900,
}) {
  const baseId = useId()
  const [busy, setBusy] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)
  const [loginCloseWarn, setLoginCloseWarn] = useState(false)
  const [displayName, setDisplayName] = useState('')
  const [group, setGroup] = useState('')
  const [proxyId, setProxyId] = useState('none')
  const [deviceId, setDeviceId] = useState('none')
  const [confirmHandle, setConfirmHandle] = useState('')
  const [notes, setNotes] = useState('')
  const handledReloginNonceRef = useRef(null)
  const activeDeviceLoginIdRef = useRef(null)
  const loginWatcher = useLoginSession({
    pollIntervalMs: loginPollIntervalMs,
    onCompleted: () => {
      setLoginCloseWarn(false)
      void onChanged?.()
    },
    onError: (msg) => {
      onNotify?.(msg, true)
    },
  })

  const loginSession = loginWatcher.session
  useEffect(() => {
    if (!account || !onOpenDeviceScreen) {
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
                await loginWatcher.cancel()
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
  }, [account?.id, loginSession, loginWatcher.confirming, onOpenDeviceScreen])

  const loginActive = Boolean(loginWatcher.starting || loginWatcher.active)

  useEffect(() => {
    if (!loginActive) {
      setLoginCloseWarn(false)
    }
  }, [loginActive])

  useEffect(() => {
    loginWatcher.reset({ cancelActive: true })
  }, [account?.id])

  useEffect(() => {
    if (!account) return
    const rawGroup = account.group ?? account.groupName ?? 'default'
    setDisplayName(account.displayName || account.handle || '')
    setGroup(rawGroup === 'default' ? '' : rawGroup)
    setProxyId(account.proxyId || 'none')
    setDeviceId(account.deviceId || 'none')
    setConfirmHandle(account.handle || '')
    setNotes(account.notes || '')
    setDiscardConfirmOpen(false)
    setLoginCloseWarn(false)
  }, [account?.id, account?.displayName, account?.handle, account?.group, account?.groupName, account?.proxyId, account?.deviceId, account?.notes])

  useEffect(() => {
    if (!reloginRequest || !account || reloginRequest.accountId !== account.id) return
    if (handledReloginNonceRef.current === reloginRequest.nonce) return
    handledReloginNonceRef.current = reloginRequest.nonce
    onReloginHandled?.()
    void loginWatcher.start({
      accountId: account.id,
      forceReauth: true,
      autoClose: true,
      ...(account.runtimeKind === 'device' ? { runtimeKind: 'device', deviceId: account.deviceId } : {}),
    })
  }, [reloginRequest, account?.id])

  if (!account) return null

  const isOfficial = account.runtimeKind === 'official_api'
  const isDevice = account.runtimeKind === 'device'
  const plat = resolvePlatformInfo(account.platform)
  const cons = account.consistency || { level: 'warn', score: 0, checks: [], remediation: [] }
  const personaLabel = formatPersonaLabel(account.profilePersona)
  const origDisplayName = account.displayName || account.handle
  const origGroup = (account.group ?? account.groupName) || 'default'
  const origProxyId = account.proxyId || 'none'
  const origDeviceId = account.deviceId || 'none'
  const origNotes = account.notes || ''
  const nextDisplayName = displayName.trim() || account.handle
  const nextGroup = group.trim() || 'default'
  const nextProxyId = proxyId || 'none'
  const nextDeviceId = deviceId || 'none'
  const proxyDirty = !isDevice && nextProxyId !== origProxyId
  const deviceDirty = isDevice && nextDeviceId !== origDeviceId
  const isDirty =
    nextDisplayName !== origDisplayName ||
    nextGroup !== origGroup ||
    proxyDirty ||
    deviceDirty ||
    notes !== origNotes
  const agentEnabled = Boolean(account.agent_usable ?? account.agentUsable)
  const selectedDevice = isDevice && nextDeviceId !== 'none'
    ? devices.find((d) => d.id === nextDeviceId) || null
    : null
  const peerAccountCount = isDevice && nextDeviceId !== 'none'
    ? accounts.filter((a) => a && a.status !== 'archived' && a.runtimeKind === 'device' && a.deviceId === nextDeviceId).length
    : 0
  const hasDistinctDisplayName = Boolean(
    account.displayName && account.displayName.trim() && account.displayName.trim() !== account.handle,
  )

  const handleCloseDrawer = () => {
    if (busy) return
    if (loginActive) {
      setLoginCloseWarn(true)
      onNotify?.(t('loginActiveCloseWarn'), true)
      return
    }
    if (isDirty) {
      setDiscardConfirmOpen(true)
      return
    }
    loginWatcher.reset({ cancelActive: true })
    onClose?.()
  }

  const proxyOptions = [
    { value: 'none', label: t('unassigned') },
    ...proxies.map((px) => ({ value: px.id, label: formatProxyOptionLabel(px) })),
  ]
  const deviceOptions = [
    { value: 'none', label: t('deviceUnboundLabel') },
    ...devices.map((d) => ({
      value: d.id,
      label: `${d.name || d.model || d.id} (${d.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')})${d.maintenance ? ` (${t('deviceStatusMaintenance')})` : ''}`,
    })),
  ]

  const runAction = async (fn, { closeOnSuccess = false } = {}) => {
    setBusy(true)
    try {
      await fn()
      await onChanged()
      if (closeOnSuccess) onClose()
      return true
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
    } finally {
      setBusy(false)
    }
  }

  const renderLoginStatus = () => (
    account.loginState === 'logged_in' ? (
      <span className="omnimux-social-status-dot" data-tone="success">
        <span className="omnimux-social-dot" aria-hidden="true" />
        <span>{loginLabel(account.loginState, t)}</span>
      </span>
    ) : (
      <Badge variant={accountLoginBadgeVariant(account.loginState)}>
        {loginLabel(account.loginState, t)}
      </Badge>
    )
  )

  return (
    <>
      <Drawer
        open={Boolean(account)}
        onClose={handleCloseDrawer}
        title={t('inspectorTitle')}
        width="min(440px, 100vw)"
        footer={
          <div className="omnimux-social-toolbar-row">
            <Button
              variant="danger"
              size="sm"
              disabled={busy || loginActive}
              onClick={() => setConfirmDeleteOpen(true)}
            >
              {isOfficial ? t('officialDisconnectBtn') : t('deleteAccount')}
            </Button>
            {isOfficial ? (
              <div className="omnimux-social-row">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => runAction(() => api.probeAccountLogin(account.id))}
                >
                  {t('refresh')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (onOfficialReconnect) {
                      onOfficialReconnect()
                      return
                    }
                    void runAction(async () => {
                      const res = await api.startOfficialConnect({ platform: 'tiktok' })
                      if (res?.authUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
                        window.open(res.authUrl, '_blank', 'noopener,noreferrer')
                      }
                      onNotify?.(t('officialConnectingHint'), false)
                    })
                  }}
                >
                  {t('officialReconnectBtn')}
                </Button>
              </div>
            ) : (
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
              {isDevice ? (
                account.deviceLeaseAccountId === account.id && account.deviceId && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => runAction(() => api.stopAccountBrowser(account.id))}
                  >
                    {t('deviceReleaseLeaseBtn')}
                  </Button>
                )
              ) : (
                account.profileRunning && account.profileId && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => runAction(() => api.stopAccountBrowser(account.id))}
                  >
                    {t('stopBrowser')}
                  </Button>
                )
              )}
              <Button
                variant="primary"
                size="sm"
                disabled={busy || (isDevice ? !account.deviceId : !account.profileId)}
                onClick={() => (
                  onLaunchAccount
                    ? void onLaunchAccount(account)
                    : void runAction(() => api.launchAccountBrowser(account.id))
                )}
              >
                {isDevice ? t('deviceOpenScreenBtn') : t('openBrowser')}
              </Button>
            </div>
            )}
          </div>
        }
      >
        <div className="omnimux-social-drawer-section">
          <div className="omnimux-social-card-head">
            <div className="omnimux-social-card-title">
              <PlatformBadge platform={account.platform} size={20} shape="rounded" />
              <span>{hasDistinctDisplayName ? account.displayName : account.handle}</span>
              {hasDistinctDisplayName && (
                <span className="omnimux-social-muted-tag">{account.handle}</span>
              )}
              <span className="omnimux-social-muted-tag">{plat.label}</span>
            </div>
            <div className="omnimux-social-acc-status-wrap">
              {isDevice ? (
                account.deviceLeaseAccountId === account.id && (
                  <span className="omnimux-social-running-pill">{t('deviceStatusBusy')}</span>
                )
              ) : (
                account.profileRunning && (
                  <span className="omnimux-social-running-pill">{t('windowRunning')}</span>
                )
              )}
              {renderLoginStatus()}
              {!isOfficial && (cons.level === 'pass' ? (
                <span className="omnimux-social-muted-tag">{`${consistencyLabel(cons.level, t)} ${cons.score}`}</span>
              ) : (
                <Badge variant={consistencyBadgeVariant(cons.level)}>
                  {`${consistencyLabel(cons.level, t)} ${cons.score}`}
                </Badge>
              ))}
            </div>
          </div>
          <div className="omnimux-social-kv">
            <span className="omnimux-social-kv-k">{t('colGroup')}</span>
            <span className="omnimux-social-kv-v">{formatGroupLabel(origGroup, t)}</span>
          </div>
        </div>

        {!isOfficial && (
        <div className="omnimux-social-drawer-section">
          <div className="omnimux-social-card-head">
            <h3 className="omnimux-social-section-title">{t('inspectorSectionBasic')}</h3>
            <Button
              variant="secondary"
              size="xs"
              disabled={busy || !isDirty}
              onClick={() =>
                runAction(() =>
                  api.updateAccount(account.id, {
                    displayName: nextDisplayName,
                    group: nextGroup,
                    notes,
                    ...(proxyDirty ? { proxyId: nextProxyId === 'none' ? null : nextProxyId } : {}),
                    ...(deviceDirty ? { deviceId: nextDeviceId === 'none' ? null : nextDeviceId } : {}),
                  }),
                )
              }
            >
              {t('save')}
            </Button>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-display-name`}>{t('fieldDisplayName')}</label>
            <InputField
              id={`${baseId}-display-name`}
              value={displayName}
              disabled={busy}
              onChange={(e) => setDisplayName(e.target.value)}
              aria-label={t('fieldDisplayName')}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-group`}>{t('fieldGroup')}</label>
            <InputField
              id={`${baseId}-group`}
              value={group}
              disabled={busy}
              placeholder={t('envDefaultGroupName')}
              onChange={(e) => setGroup(e.target.value)}
              aria-label={t('fieldGroup')}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-notes`}>{t('fieldNotes')}</label>
            <InputField
              id={`${baseId}-notes`}
              value={notes}
              disabled={busy}
              placeholder={t('notesPlaceholder')}
              onChange={(e) => setNotes(e.target.value)}
              aria-label={t('fieldNotes')}
            />
          </div>
        </div>
        )}

        <div className="omnimux-social-drawer-section">
          <div className="omnimux-social-card-head">
            <h3 className="omnimux-social-section-title">{t('inspectorSectionEnv')}</h3>
          </div>
          {isOfficial ? (
            <div className="omnimux-social-kv-list">
              <div className="omnimux-social-official-cap-row">
                <Badge variant="info">{t('runtimeOfficialApi')}</Badge>
                {account.capabilities?.publish_direct && (
                  <Badge variant="neutral">{t('officialCapDirectPost')}</Badge>
                )}
                {account.capabilities?.upload_draft !== false && (
                  <Badge variant="neutral">{t('officialCapInboxDraft')}</Badge>
                )}
                <Badge variant="neutral">{t('officialCapBasicProfile')}</Badge>
              </div>
              <span className="omnimux-social-official-attribution">{t('officialAttribution')}</span>
            </div>
          ) : isDevice ? (
            <>
              <div className="omnimux-social-field-group">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-device`}>{t('deviceInspectTitle')}</label>
                <DropdownSelect
                  id={`${baseId}-device`}
                  value={deviceId}
                  options={deviceOptions}
                  disabled={busy}
                  onChange={setDeviceId}
                  aria-label={t('deviceInspectTitle')}
                />
              </div>
              {selectedDevice && (
                <>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('devicePeerAccounts')}</span>
                    <div className="omnimux-social-row">
                      <span className="omnimux-social-kv-v">{peerAccountCount}</span>
                      {onNavigateDevice && (
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            onNavigateDevice(selectedDevice.id)
                            onClose?.()
                          }}
                        >
                          {t('deviceViewDetailsBtn')}
                        </Button>
                      )}
                    </div>
                  </div>
                  {selectedDevice.maintenance && (
                    <div className="omnimux-social-notice" data-tone="warn">
                      <span>
                        {selectedDevice.maintenanceReason
                          ? `${t('deviceStatusMaintenance')}: ${selectedDevice.maintenanceReason}`
                          : t('deviceMaintenanceAddWarn')}
                      </span>
                    </div>
                  )}
                </>
              )}
              <div className="omnimux-social-notice" data-tone="info">
                <span>{t('deviceNoProxyNote')}</span>
              </div>
            </>
          ) : (
            <>
              <div className="omnimux-social-field-group">
                <span className="omnimux-social-field-label">{t('colProfile')}</span>
                <div className="omnimux-social-list-row">
                  <div className="omnimux-social-row">
                    <span className={account.profileId ? 'omnimux-social-card-title' : 'omnimux-social-subline'}>
                      {account.profileId ? (account.profileName || account.profileId) : t('envStatusUnassigned')}
                    </span>
                    {personaLabel && (
                      <span className="omnimux-social-muted-tag">{personaLabel}</span>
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
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-proxy`}>{t('colProxy')}</label>
                <DropdownSelect
                  id={`${baseId}-proxy`}
                  value={proxyId}
                  options={proxyOptions}
                  disabled={busy}
                  onChange={setProxyId}
                  aria-label={t('colProxy')}
                />
              </div>
            </>
          )}
          {loginCloseWarn && loginActive && (
            <div className="omnimux-social-notice" role="alert">
              <span>{t('loginActiveCloseWarn')}</span>
            </div>
          )}
          {!isOfficial && (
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
                onClick={() => {
                  setLoginCloseWarn(false)
                  void loginWatcher.cancel()
                }}
              >
                {t('cancelLogin')}
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                loading={loginWatcher.starting}
                disabled={busy}
                onClick={() => {
                  setLoginCloseWarn(false)
                  void loginWatcher.start({
                    accountId: account.id,
                    forceReauth: true,
                    autoClose: true,
                    ...(isDevice ? { runtimeKind: 'device', deviceId: account.deviceId } : {}),
                  })
                }}
              >
                {t('reloginClearCookies')}
              </Button>
            )}
          </div>
          )}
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
              {loginWatcher.session.status === 'waiting_device_login' && (
                <div className="omnimux-social-device-panel">
                  <div className="omnimux-social-field-group">
                    <label className="omnimux-social-field-label" htmlFor={`${baseId}-relogin-handle`}>
                      {t('fieldHandle')}
                    </label>
                    <InputField
                      id={`${baseId}-relogin-handle`}
                      value={confirmHandle}
                      disabled={loginWatcher.confirming}
                      placeholder={t('deviceLoginConfirmHandlePlaceholder')}
                      onChange={(e) => setConfirmHandle(e.target.value)}
                    />
                  </div>
                  <div className="omnimux-social-row">
                    {onOpenDeviceScreen && selectedDevice && (
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          if (loginWatcher.session?.id) {
                            activeDeviceLoginIdRef.current = loginWatcher.session.id
                          }
                          onOpenDeviceScreen({
                            device: selectedDevice,
                            account,
                            loginSession: loginWatcher.session,
                            loginConfirming: loginWatcher.confirming,
                            onConfirmLogin: (payload) => loginWatcher.confirmDevice(payload),
                            onCancelLogin: async () => {
                              await loginWatcher.cancel()
                              onOpenDeviceScreen(null)
                            },
                          })
                        }}
                      >
                        {t('deviceOpenScreenBtn')}
                      </Button>
                    )}
                    <Button
                      variant="primary"
                      size="xs"
                      loading={loginWatcher.confirming}
                      disabled={!confirmHandle.trim()}
                      onClick={() =>
                        void loginWatcher.confirmDevice({
                          handle: confirmHandle.trim(),
                          displayName: nextDisplayName,
                        })
                      }
                    >
                      {t('deviceLoginConfirmBtn')}
                    </Button>
                  </div>
                </div>
              )}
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

        {!isOfficial && (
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
                {chk.level === 'pass' ? (
                  <span className="omnimux-social-muted-tag">{consistencyLabel(chk.level, t)}</span>
                ) : (
                  <Badge variant={consistencyBadgeVariant(chk.level)}>{consistencyLabel(chk.level, t)}</Badge>
                )}
              </div>
            ))}
          </div>
        </div>
        )}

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
              aria-checked={agentEnabled}
              aria-label={t('agentUsableOn')}
              data-drawer-agent-toggle={account.id}
              disabled={busy}
              onClick={() => runAction(() => api.setAgentUsable(account.id, !agentEnabled))}
            >
              <span className="omnimux-social-switch-thumb" />
            </Button>
          </div>
        </div>
      </Drawer>

      <ConfirmModal
        open={discardConfirmOpen}
        onClose={() => setDiscardConfirmOpen(false)}
        title={t('drawerUnsavedTitle')}
        message={t('drawerUnsavedDesc')}
        confirmVariant="danger"
        confirmLabel={t('drawerDiscardConfirm')}
        cancelLabel={t('drawerKeepEditing')}
        onConfirm={() => {
          setDiscardConfirmOpen(false)
          loginWatcher.reset({ cancelActive: true })
          onClose?.()
        }}
      />

      <ConfirmModal
        open={confirmDeleteOpen}
        onClose={() => {
          if (!busy) setConfirmDeleteOpen(false)
        }}
        title={isOfficial ? t('officialDisconnectTitle') : t('confirmDeleteAccountTitle')}
        message={isOfficial ? t('officialDisconnectDesc') : t('confirmDeleteAccountDesc')}
        confirmVariant="danger"
        confirmLabel={isOfficial ? t('officialDisconnectBtn') : t('deleteAccount')}
        cancelLabel={t('cancel')}
        confirmLoading={busy}
        onConfirm={() => {
          void runAction(async () => {
            const res = await api.deleteAccount(account.id, true)
            setConfirmDeleteOpen(false)
            if (['failed', 'trashed_only'].includes(res?.profileCleanup?.status)) {
              onNotify?.(t('deleteProfileCleanupWarn'), true)
            }
          }, { closeOnSuccess: true })
        }}
      />
    </>
  )
}
