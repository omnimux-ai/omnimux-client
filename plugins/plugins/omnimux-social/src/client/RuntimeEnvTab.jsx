import { useEffect, useId, useState } from 'react'
import { Badge, Button, ConfirmModal, copyToClipboard, DropdownSelect, InputField, ModalDialog } from 'dsh-ui-kit'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { api } from './api.js'
import { CloudIcon, PhoneDeviceIcon } from './icons.jsx'
import { LocalDeviceConnectModal } from './LocalDeviceConnectModal.jsx'

function formatBinarySource(source, t) {
  if (source === 'configured') return t('sourceConfigured')
  if (source === 'managed') return t('sourceManaged')
  if (source === 'legacy-pibrowse') return t('sourceLegacy')
  if (source === 'standalone') return t('sourceStandalone')
  if (source === 'sidecar') return t('sourceSidecar')
  return null
}

export function RuntimeEnvTab({
  overview,
  overviewLoading = false,
  overviewError = null,
  stageVisible = true,
  profiles,
  proxies,
  blocklists,
  extensions,
  accounts = [],
  devices = [],
  deviceToolchain = null,
  onOpenDeviceScreen,
  bootstrapping = false,
  onAutoSetup,
  onCancelSetup,
  t,
  notify,
  reloadAll,
}) {
  const baseId = useId()
  const [busyKey, setBusyKey] = useState(null)
  const [pathsOpen, setPathsOpen] = useState(false)
  const [addProfileOpen, setAddProfileOpen] = useState(false)
  const [proxyModalOpen, setProxyModalOpen] = useState(false)
  const [editingProxy, setEditingProxy] = useState(null)
  const [clearCacheOpen, setClearCacheOpen] = useState(false)
  const [deleteProxyTarget, setDeleteProxyTarget] = useState(null)
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [deviceConnectOpen, setDeviceConnectOpen] = useState(false)
  const [editingDevice, setEditingDevice] = useState(null)
  const [deviceEditName, setDeviceEditName] = useState('')
  const [deviceEditNetNote, setDeviceEditNetNote] = useState('')
  const [deviceEditExitTag, setDeviceEditExitTag] = useState('')
  const [deleteDeviceTarget, setDeleteDeviceTarget] = useState(null)
  const [detachAccountsOnDelete, setDetachAccountsOnDelete] = useState(true)

  const [agentPathInput, setAgentPathInput] = useState(overview?.config?.agentPath || '')
  const [corePathInput, setCorePathInput] = useState(overview?.config?.corePath || '')
  const [newProfileName, setNewProfileName] = useState('')
  const [proxyName, setProxyName] = useState('')
  const [proxyKind, setProxyKind] = useState('http')
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('')
  const [proxyUser, setProxyUser] = useState('')
  const [proxyPass, setProxyPass] = useState('')
  const [proxyFieldErrors, setProxyFieldErrors] = useState({})
  const [proxyResults, setProxyResults] = useState({})
  const [teamUrl, setTeamUrl] = useState(overview?.team?.configuredServerUrl || '')
  const [teamEmail, setTeamEmail] = useState('')
  const [teamPassword, setTeamPassword] = useState('')

  useEffect(() => {
    setAgentPathInput(overview?.config?.agentPath || '')
    setCorePathInput(overview?.config?.corePath || '')
    if (overview?.team?.configuredServerUrl) setTeamUrl(overview.team.configuredServerUrl)
  }, [overview?.config?.agentPath, overview?.config?.corePath, overview?.team?.configuredServerUrl])

  useEffect(() => {
    if (stageVisible === false) {
      setPathsOpen(false)
      setAddProfileOpen(false)
      setProxyModalOpen(false)
      setEditingProxy(null)
      setClearCacheOpen(false)
      setDeleteProxyTarget(null)
      setDisconnectOpen(false)
      setDeviceConnectOpen(false)
      setEditingDevice(null)
      setDeleteDeviceTarget(null)
    }
  }, [stageVisible])

  if (overviewLoading && !overview) {
    return (
      <div className="omnimux-social-skeleton-grid" aria-busy="true" aria-label={t('overviewLoadingTitle')}>
        {[0, 1, 2].map((idx) => (
          <div key={idx} className="omnimux-social-skeleton-card">
            <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-lg" />
            <div className="omnimux-social-skeleton-line" />
            <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-sm" />
          </div>
        ))}
      </div>
    )
  }

  if (overviewError && !overview) {
    return null
  }

  const sidecar = overview?.sidecar || {}
  const platform = overview?.platform || {}
  const agent = overview?.agent || {}
  const core = overview?.core || {}
  const widevine = overview?.widevine || {}
  const mcp = overview?.mcp || {}
  const team = overview?.team || {}
  const autoStartEnabled = Boolean(overview?.config?.autoStartSidecar)
  const residentEnabled = overview?.config?.residentSessions !== false
  const residentCount = Math.max(0, Number(overview?.residentSessions?.count ?? 0) || 0)
  const maxLiveProfiles = Math.max(1, Number(overview?.config?.maxLiveProfiles ?? 4) || 4)
  const configuredIdleSec = Number(overview?.config?.sessionIdleSeconds ?? 1800)
  const residentIdleValue = String(Number.isFinite(configuredIdleSec) && configuredIdleSec > 0 ? Math.trunc(configuredIdleSec) : 1800)
  const baseIdleOptions = [
    { value: '300', label: t('residentIdle5m') },
    { value: '900', label: t('residentIdle15m') },
    { value: '1800', label: t('residentIdle30m') },
    { value: '3600', label: t('residentIdle60m') },
  ]
  const residentIdleOptions = baseIdleOptions.some((o) => o.value === residentIdleValue)
    ? baseIdleOptions
    : [
        ...baseIdleOptions,
        {
          value: residentIdleValue,
          label: t('residentIdleCustomMin').replace('{m}', String(Math.max(1, Math.round(Number(residentIdleValue) / 60)))),
        },
      ]
  const configuredUploadSec = Number(overview?.config?.publishUploadTimeoutSeconds ?? 600)
  const uploadTimeoutValue = String(
    Number.isFinite(configuredUploadSec)
      ? Math.max(120, Math.min(1800, Math.trunc(configuredUploadSec)))
      : 600,
  )
  const baseUploadTimeoutOptions = [
    { value: '120', label: t('envUploadTimeoutMin').replace('{m}', '2') },
    { value: '300', label: t('envUploadTimeoutMin').replace('{m}', '5') },
    { value: '600', label: t('envUploadTimeoutMin').replace('{m}', '10') },
    { value: '900', label: t('envUploadTimeoutMin').replace('{m}', '15') },
    { value: '1200', label: t('envUploadTimeoutMin').replace('{m}', '20') },
    { value: '1800', label: t('envUploadTimeoutMin').replace('{m}', '30') },
  ]
  const uploadTimeoutOptions = baseUploadTimeoutOptions.some((o) => o.value === uploadTimeoutValue)
    ? baseUploadTimeoutOptions
    : [
        ...baseUploadTimeoutOptions,
        { value: uploadTimeoutValue, label: t('envUploadTimeoutSec').replace('{s}', uploadTimeoutValue) },
      ]
  const agentInst = overview?.installer?.agent
  const coreInst = overview?.installer?.core
  const agentSourceLabel = agent.installed ? formatBinarySource(agent.source, t) : null
  const coreSourceLabel = core.installed ? formatBinarySource(core.source, t) : null
  const canDownloadAgent = agentInst?.status === 'downloading'
  const canDownloadCore = coreInst?.status === 'downloading'
  const isDownloadingOrExtracting =
    ['downloading', 'extracting'].includes(agentInst?.status) ||
    ['downloading', 'extracting'].includes(coreInst?.status)
  const isPreparing = Boolean(
    bootstrapping ||
    isDownloadingOrExtracting ||
    ['installing_agent', 'installing_core', 'starting'].includes(overview?.bootstrap?.status) ||
    sidecar.state === 'starting',
  )
  const activePct =
    canDownloadAgent
      ? agentInst?.progress?.percent
      : canDownloadCore
        ? coreInst?.progress?.percent
        : null
  const sidecarStopped = Boolean(overview?.sidecar && !sidecar.running)
  const mcpLabel = mcp.state === 'unavailable' || mcp.state === 'error' || mcp.error ||
    !Number.isInteger(mcp.liveToolsCount) || !Number.isInteger(mcp.expectedToolsCount)
    ? t('statusError')
    : `${mcp.liveToolsCount} / ${mcp.expectedToolsCount}`
  const runtimeIssues = []
  const seenIssueDetails = new Set()
  const pushRuntimeIssue = (key, labelKey, detail) => {
    const text = typeof detail === 'string' ? detail.trim() : ''
    if (!text || seenIssueDetails.has(text)) return
    seenIssueDetails.add(text)
    runtimeIssues.push({ key, label: t(labelKey), detail: text })
  }
  if (!sidecar.running) pushRuntimeIssue('sidecar', 'envDiagSidecarError', sidecar.lastError)
  pushRuntimeIssue('agent', 'envDiagAgentProblem', agent.problem)
  pushRuntimeIssue('core', 'envDiagCoreProblem', core.problem)

  const handleCopyDiagnostics = async () => {
    setBusyKey('copy_diag')
    try {
      const res = await api.getRuntimeDiagnostics()
      const text = JSON.stringify(res?.diagnostics || res || {}, null, 2)
      const ok = await copyToClipboard(text)
      notify(ok ? t('envCopyDiagOk') : t('errorOperation'), !ok)
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyKey(null)
    }
  }

  const runAction = async (key, fn) => {
    setBusyKey(key)
    try {
      await fn()
      await reloadAll({ silent: true })
      return true
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
      return false
    } finally {
      setBusyKey(null)
    }
  }

  const pickFile = async (setter, mode, title) => {
    const res = await requestFilePicker(
      { mode, title },
      async () => ({ ok: false, status: 503, body: { path: null } }),
    )
    if (res?.ok && res.body?.path) setter(res.body.path)
  }

  const openAddProxyModal = () => {
    setEditingProxy(null)
    setProxyName('')
    setProxyKind('http')
    setProxyHost('')
    setProxyPort('')
    setProxyUser('')
    setProxyPass('')
    setProxyFieldErrors({})
    setProxyModalOpen(true)
  }

  const openEditProxyModal = (px) => {
    const defaultLabel = px?.host && px?.port != null ? `${px.host}:${px.port}` : ''
    const rawName = String(px?.name || '').trim()
    setEditingProxy(px)
    setProxyName(rawName && rawName !== defaultLabel ? rawName : '')
    setProxyKind(String(px?.kind || px?.scheme || px?.protocol || 'http').toLowerCase() === 'socks5' ? 'socks5' : 'http')
    setProxyHost(String(px?.host || ''))
    setProxyPort(px?.port != null ? String(px.port) : '')
    setProxyUser(String(px?.username || ''))
    setProxyPass('')
    setProxyFieldErrors({})
    setProxyModalOpen(true)
  }

  const handleSaveProxy = async () => {
    const trimmedHost = proxyHost.trim()
    const trimmedPort = proxyPort.trim()
    const portNum = Number(trimmedPort)
    const errors = {}
    if (!trimmedHost) {
      errors.host = t('proxyHostRequired')
    }
    if (!trimmedPort || !/^\d+$/.test(trimmedPort) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      errors.port = t('proxyPortInvalid')
    }
    if (errors.host || errors.port) {
      setProxyFieldErrors(errors)
      return
    }
    setProxyFieldErrors({})

    const trimmedName = proxyName.trim()
    const trimmedUser = proxyUser.trim()
    const isEdit = Boolean(editingProxy?.id)
    const payload = {
      ...(isEdit ? { id: editingProxy.id } : {}),
      ...(trimmedName
        ? { name: trimmedName }
        : isEdit
          ? { name: `${trimmedHost}:${portNum}` }
          : {}),
      kind: proxyKind,
      host: trimmedHost,
      port: portNum,
      ...(trimmedUser
        ? { username: trimmedUser }
        : isEdit
          ? { username: null }
          : {}),
      ...(proxyPass ? { password: proxyPass } : {}),
    }

    const ok = await runAction('save_proxy', async () => {
      await api.upsertProxy(payload)
      if (isEdit && editingProxy?.id) {
        setProxyResults((prev) => {
          if (!(editingProxy.id in prev)) return prev
          const next = { ...prev }
          delete next[editingProxy.id]
          return next
        })
      }
      setProxyName('')
      setProxyHost('')
      setProxyPort('')
      setProxyUser('')
      setProxyPass('')
    })
    if (ok) {
      setProxyModalOpen(false)
      setEditingProxy(null)
    }
  }

  const handleCheckProxy = async (px) => {
    setBusyKey(`chk_${px.id}`)
    try {
      const raw = await api.checkProxy({ proxyId: px.id })
      const result = raw?.result && typeof raw.result === 'object' ? raw.result : raw || {}
      const ok = raw?.ok !== false && result.ok !== false && !result.error
      const rawLat = result.latency_ms ?? result.latencyMs ?? raw?.latency_ms ?? raw?.latencyMs
      const ms = typeof rawLat === 'number' && Number.isFinite(rawLat) ? Math.round(rawLat) : null
      const ip = result.ip || result.exit_ip || raw?.ip || raw?.exitIp || null
      const reason = ok ? null : String(result.error || result.message || raw?.error || raw?.message || t('errorOperation'))
      setProxyResults((prev) => ({
        ...prev,
        [px.id]: { ok, ms, ip, reason },
      }))
      if (!ok) {
        notify(t('proxyProbeFail').replace('{reason}', reason), true)
      }
      await reloadAll({ silent: true })
    } catch (err) {
      const reason = err instanceof Error ? err.message : t('errorOperation')
      setProxyResults((prev) => ({
        ...prev,
        [px.id]: { ok: false, ms: null, ip: null, reason },
      }))
      notify(t('proxyProbeFail').replace('{reason}', reason), true)
    } finally {
      setBusyKey(null)
    }
  }

  const proxyKindOptions = [
    { value: 'http', label: 'HTTP' },
    { value: 'socks5', label: 'SOCKS5' },
  ]

  return (
    <>
      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <div className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('envDriverCard')}</h2>
            {sidecar.running ? (
              <span className="omnimux-social-status-dot" data-tone="success">
                <span className="omnimux-social-dot" aria-hidden="true" />
                <span>{t('statusRunning')}</span>
              </span>
            ) : isPreparing ? (
              <Badge variant="info">{t('statusPreparing')}</Badge>
            ) : (
              <Badge variant={sidecar.state === 'error' ? 'error' : !core.installed ? 'warning' : 'neutral'}>
                {sidecar.state === 'error' ? t('statusError') : !core.installed ? t('statusNeedsSetup') : t('statusStopped')}
              </Badge>
            )}
          </div>
          <div className="omnimux-social-inline-switch-wrap">
            <span>{t('autoStartBgLabel')}</span>
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-switch"
              role="switch"
              aria-checked={autoStartEnabled}
              aria-label={t('autoStartBgLabel')}
              disabled={busyKey === 'auto_start'}
              onClick={() =>
                runAction('auto_start', () =>
                  api.configurePaths({ autoStartSidecar: !autoStartEnabled, confirm: true }),
                )
              }
            >
              <span className="omnimux-social-switch-thumb" />
            </Button>
          </div>
        </div>

        <div className="omnimux-social-resident-bar">
          <div className="omnimux-social-row">
            <div className="omnimux-social-inline-switch-wrap">
              <span>{t('residentSessionsLabel')}</span>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-switch"
                role="switch"
                aria-checked={residentEnabled}
                aria-label={t('residentSessionsLabel')}
                disabled={busyKey === 'resident_sessions'}
                onClick={() =>
                  runAction('resident_sessions', () =>
                    api.configurePaths({ residentSessions: !residentEnabled, confirm: true }),
                  )
                }
              >
                <span className="omnimux-social-switch-thumb" />
              </Button>
            </div>
            <div className="omnimux-social-inline-switch-wrap">
              <span>{t('sessionIdleLabel')}</span>
              <DropdownSelect
                id={`${baseId}-session-idle`}
                className="omnimux-social-idle-select"
                value={residentIdleValue}
                options={residentIdleOptions}
                disabled={!residentEnabled || busyKey === 'session_idle'}
                aria-label={t('sessionIdleLabel')}
                onChange={(val) =>
                  runAction('session_idle', () =>
                    api.configurePaths({ sessionIdleSeconds: Number(val), confirm: true }),
                  )
                }
              />
            </div>
            <div className="omnimux-social-inline-switch-wrap">
              <span>{t('envUploadTimeoutLabel')}</span>
              <DropdownSelect
                id={`${baseId}-upload-timeout`}
                className="omnimux-social-idle-select"
                data-runtime-upload-timeout="true"
                value={uploadTimeoutValue}
                options={uploadTimeoutOptions}
                disabled={busyKey === 'upload_timeout'}
                aria-label={t('envUploadTimeoutLabel')}
                onChange={(val) =>
                  runAction('upload_timeout', () =>
                    api.configurePaths({ publishUploadTimeoutSeconds: Number(val), confirm: true }),
                  )
                }
              />
            </div>
          </div>
          <div className="omnimux-social-row">
            <span className="omnimux-social-muted-tag" data-resident-count={String(residentCount)}>
              {t('residentCountTag')
                .replace('{count}', String(residentCount))
                .replace('{max}', String(maxLiveProfiles))}
            </span>
            <Button
              variant="ghost"
              size="xs"
              disabled={residentCount === 0}
              loading={busyKey === 'release_sessions'}
              onClick={() =>
                runAction('release_sessions', () => api.releaseResidentSessions({}))
              }
            >
              {t('releaseSessions')}
            </Button>
          </div>
        </div>

        {isPreparing && (
          <div className="omnimux-social-notice-col">
            <span className="omnimux-social-subline">
              {`${canDownloadAgent ? t('downloadingAgent') : canDownloadCore ? t('downloadingCore') : t('statusPreparing')}${typeof activePct === 'number' ? ` ${activePct}%` : ''}`}
            </span>
            <div className="omnimux-social-progress-track">
              <div className="omnimux-social-progress-fill" style={{ '--social-progress': (activePct ?? 15) / 100 }} />
            </div>
          </div>
        )}

        {!isPreparing && runtimeIssues.length > 0 && (
          <div className="omnimux-social-notice" data-tone="error" role="alert" data-runtime-diagnostics="true">
            <div className="omnimux-social-notice-col">
              {runtimeIssues.map((issue) => (
                <div key={issue.key}>
                  <strong>{issue.label}</strong>
                  {' '}
                  <span>{issue.detail}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="omnimux-social-row">
          {!isPreparing && platform.prebuiltSupported && (!agent.installed || !core.installed) && (
            <Button variant="primary" size="sm" loading={busyKey === 'auto_setup'} onClick={() => void (onAutoSetup ? onAutoSetup() : runAction('auto_setup', () => api.runtime({ action: 'ensure_ready', autoInstall: true, force: true })))}>
              {t('setupOneClick')}
            </Button>
          )}
          {(canDownloadAgent || canDownloadCore) && (
            <Button variant="outline" size="sm" onClick={() => void (onCancelSetup ? onCancelSetup() : runAction('cancel_install', () => api.runtime({ action: 'cancel_install', target: 'all' })))}>
              {t('cancelDownload')}
            </Button>
          )}
          {sidecar.running ? (
            <>
              <Button variant="secondary" size="sm" loading={busyKey === 'restart'} onClick={() => runAction('restart', () => api.runtime({ action: 'restart' }))}>
                {t('restartSidecar')}
              </Button>
              <Button variant="ghost" size="sm" loading={busyKey === 'stop'} onClick={() => runAction('stop', () => api.runtime({ action: 'stop' }))}>
                {t('stopSidecar')}
              </Button>
            </>
          ) : (
            <Button
              variant={agent.installed && core.installed ? 'primary' : 'secondary'}
              size="sm"
              disabled={isPreparing}
              loading={busyKey === 'start'}
              onClick={() => runAction('start', () => api.runtime({ action: 'start' }))}
            >
              {t('startSidecar')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setPathsOpen(true)}>
            {t('configurePaths')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-runtime-copy-diag="true"
            loading={busyKey === 'copy_diag'}
            onClick={() => void handleCopyDiagnostics()}
          >
            {t('envCopyDiagBtn')}
          </Button>
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <PhoneDeviceIcon size={16} />
            <h2 className="omnimux-social-card-title">{t('deviceRuntimeSectionTitle')}</h2>
            <span className="omnimux-social-muted-tag">{devices.length}</span>
          </span>
          <Button variant="primary" size="sm" onClick={() => setDeviceConnectOpen(true)}>
            {t('deviceConnectBtn')}
          </Button>
        </div>

        {deviceToolchain && deviceToolchain.supported === false && (
          <div className="omnimux-social-notice" role="status">
            <span>{t('deviceToolchainWarnTitle')}</span>
          </div>
        )}

        {devices.length === 0 ? (
          <div className="omnimux-social-subline">{t('deviceNoneConnected')}</div>
        ) : (
          <div className="omnimux-social-device-list">
            {devices.map((dev) => {
              const boundCount = Number(dev.boundAccountCount || 0)
              const endpointText = dev.transport === 'wifi'
                ? `${dev.host || ''}:${dev.wdaPort || 8100}`
                : `${t('deviceTransportUsb')} :${dev.wdaPort || 8100}`
              const leaseOwner = dev.lease?.accountId
                ? accounts.find((a) => a.id === dev.lease.accountId)
                : null
              const leaseLabel = leaseOwner
                ? (leaseOwner.handle || leaseOwner.displayName || leaseOwner.id)
                : dev.lease?.accountId
              return (
                <div key={dev.id} className="omnimux-social-device-row">
                  <div className="omnimux-social-device-row-main">
                    <span className="omnimux-social-device-icon-box" aria-hidden="true">
                      <PhoneDeviceIcon size={16} />
                    </span>
                    <div className="omnimux-social-device-info">
                      <div className="omnimux-social-device-title-row">
                        <span className="omnimux-social-device-name">{dev.name || dev.model || dev.id}</span>
                        <Badge variant="neutral">
                          {dev.transport === 'wifi' ? t('deviceTransportWifi') : t('deviceTransportUsb')}
                        </Badge>
                        <Badge variant={dev.wdaReady ? 'success' : dev.lease ? 'info' : 'warning'}>
                          {dev.wdaReady
                            ? t('deviceStatusOnline')
                            : dev.lease
                              ? t('deviceStatusBusy')
                              : t('deviceStatusWdaMissing')}
                        </Badge>
                        <span className="omnimux-social-muted-tag">
                          {t('deviceBoundCount').replace('{n}', String(boundCount))}
                        </span>
                      </div>
                      <div className="omnimux-social-device-sub">
                        <span className="omnimux-social-mono">{endpointText}</span>
                        {dev.osVersion && <span>{`iOS ${dev.osVersion}`}</span>}
                        {dev.networkNote && <span>{dev.networkNote}</span>}
                        {dev.exitTag && <span className="omnimux-social-mono">{dev.exitTag}</span>}
                        <span>
                          {dev.lease?.accountId
                            ? t('deviceLeaseInUseBy').replace('{name}', leaseLabel)
                            : t('deviceIdle')}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="omnimux-social-device-actions">
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => onOpenDeviceScreen?.({ device: dev })}
                    >
                      {t('deviceOpenScreenBtn')}
                    </Button>
                    <Button
                      variant="outline"
                      size="xs"
                      loading={busyKey === `dev_chk_${dev.id}`}
                      onClick={() => void runAction(`dev_chk_${dev.id}`, () => api.connectDevice(dev.id))}
                    >
                      {t('deviceCheckHealthAction')}
                    </Button>
                    {dev.lease && (
                      <Button
                        variant="ghost"
                        size="xs"
                        loading={busyKey === `dev_rel_${dev.id}`}
                        onClick={() => void runAction(`dev_rel_${dev.id}`, () => api.releaseDeviceLease(dev.id))}
                      >
                        {t('deviceReleaseLeaseBtn')}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setEditingDevice(dev)
                        setDeviceEditName(dev.name || '')
                        setDeviceEditNetNote(dev.networkNote || '')
                        setDeviceEditExitTag(dev.exitTag || '')
                      }}
                    >
                      {t('proxyEdit')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setDetachAccountsOnDelete(boundCount > 0)
                        setDeleteDeviceTarget(dev)
                      }}
                    >
                      {t('proxyDelete')}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        <div className="omnimux-social-cloud-card">
          <div className="omnimux-social-device-info">
            <div className="omnimux-social-device-title-row">
              <CloudIcon size={15} />
              <span className="omnimux-social-device-name">{t('deviceCloudSectionTitle')}</span>
              <Badge variant="neutral">{t('deviceProviderCloudBadge')}</Badge>
            </div>
            <span className="omnimux-social-subline">{t('deviceCloudSectionDesc')}</span>
          </div>
          <Button variant="secondary" size="sm" disabled>
            {t('deviceProviderCloud')}
          </Button>
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('proxiesTitle')}</h2>
            {!sidecarStopped && <span className="omnimux-social-muted-tag">{proxies.length}</span>}
          </span>
          <Button variant="primary" size="sm" disabled={!sidecar.running} onClick={openAddProxyModal}>
            {t('addProxy')}
          </Button>
        </div>
        {sidecarStopped && (
          <div className="omnimux-social-subline">{t('runtimeStoppedZeroHint')}</div>
        )}
        {proxies.length > 0 && (
          <div className="omnimux-social-item-list">
            {proxies.map((px) => {
              const probe = proxyResults[px.id] || null
              const probeText = probe
                ? probe.ok
                  ? (probe.ip
                      ? t('proxyProbeOkExit')
                          .replace('{ms}', String(probe.ms ?? 0))
                          .replace('{ip}', probe.ip)
                      : t('proxyProbeOk').replace('{ms}', String(probe.ms ?? 0)))
                  : t('proxyProbeFail').replace('{reason}', probe.reason || t('errorOperation'))
                : null
              return (
                <div key={px.id} className="omnimux-social-list-row">
                  <div>
                    <div className="omnimux-social-row">
                      <span className="omnimux-social-card-title">{px.name || `${px.host}:${px.port}`}</span>
                      {probe && (
                        <span
                          className="omnimux-social-net-pill"
                          data-tone={probe.ok ? 'ok' : 'error'}
                          data-proxy-probe={px.id}
                          title={probe.ok ? (probe.ip || undefined) : (probe.reason || undefined)}
                        >
                          {probeText}
                        </span>
                      )}
                    </div>
                    <div className="omnimux-social-subline omnimux-social-mono">
                      {`${px.kind || 'http'}://${px.host}:${px.port}${px.last_country ? ` (${px.last_country} ${px.last_ip || ''})` : ''}`}
                    </div>
                  </div>
                  <div className="omnimux-social-row">
                    <Button variant="secondary" size="xs" loading={busyKey === `chk_${px.id}`} onClick={() => void handleCheckProxy(px)}>
                      {t('proxyCheck')}
                    </Button>
                    <Button variant="ghost" size="xs" onClick={() => openEditProxyModal(px)}>
                      {t('proxyEdit')}
                    </Button>
                    <Button variant="ghost" size="xs" onClick={() => setDeleteProxyTarget(px)}>
                      {t('proxyDelete')}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('profilesTitle')}</h2>
            {!sidecarStopped && <span className="omnimux-social-muted-tag">{profiles.length}</span>}
          </span>
          <Button variant="secondary" size="sm" disabled={!sidecar.running} onClick={() => setAddProfileOpen(true)}>
            {t('addProfile')}
          </Button>
        </div>
        {sidecarStopped && (
          <div className="omnimux-social-subline">{t('runtimeStoppedZeroHint')}</div>
        )}
        {profiles.length > 0 && (
          <div className="omnimux-social-item-list">
            {profiles.map((prof) => (
              <div key={prof.id} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <span className="omnimux-social-card-title">{prof.name}</span>
                  {prof.id && prof.id !== prof.name && (
                    <span className="omnimux-social-muted-tag omnimux-social-mono">{prof.id}</span>
                  )}
                </div>
                <Button
                  variant={prof.running ? 'outline' : 'secondary'}
                  size="xs"
                  loading={busyKey === `prof_${prof.id}`}
                  onClick={() =>
                    runAction(`prof_${prof.id}`, () =>
                      prof.running ? api.stopProfile(prof.id) : api.launchProfile(prof.id),
                    )
                  }
                >
                  {prof.running ? t('stopBrowser') : t('openBrowser')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <details className="omnimux-social-disclosure">
        <summary>
          <span className="omnimux-social-row">
            <span>{t('envAdvancedTitle')}</span>
            <span className="omnimux-social-muted-tag">
              {sidecarStopped ? t('statusStopped') : `MCP ${mcpLabel}`}
            </span>
          </span>
        </summary>
        <div className="omnimux-social-disclosure-body">
          <div className="omnimux-social-kv-list">
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('envPlatformLabel')}</span>
              <span className="omnimux-social-kv-v omnimux-social-mono">{platform.targetKey || 'unknown'}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('envSocketLabel')}</span>
              <span className="omnimux-social-kv-path omnimux-social-mono" title={overview?.paths?.socketPath || undefined}>{overview?.paths?.socketPath || ''}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('envDataDirLabel')}</span>
              <span className="omnimux-social-kv-path omnimux-social-mono" title={overview?.paths?.dataDir || undefined}>{overview?.paths?.dataDir || ''}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">fury-agent</span>
              <div className="omnimux-social-kv-right">
                {agentSourceLabel && <span className="omnimux-social-muted-tag">{agentSourceLabel}</span>}
                <span className="omnimux-social-kv-path omnimux-social-mono" title={agent.installed ? agent.path : undefined}>
                  {agent.installed ? agent.path : t('notInstalled')}
                </span>
              </div>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">Chromium Core</span>
              <div className="omnimux-social-kv-right">
                {coreSourceLabel && <span className="omnimux-social-muted-tag">{coreSourceLabel}</span>}
                <span className="omnimux-social-kv-path omnimux-social-mono" title={core.installed ? core.path : undefined}>
                  {core.installed ? core.path : t('notInstalled')}
                </span>
              </div>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">Widevine</span>
              <span className="omnimux-social-kv-v">{widevine.available ? t('widevineAvailable') : t('widevineNotBundled')}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('envMcpCard')}</span>
              <span className="omnimux-social-kv-v omnimux-social-mono">
                {sidecarStopped ? t('runtimeStoppedZeroHint') : mcpLabel}
              </span>
            </div>
          </div>

          <div className="omnimux-social-row">
            {platform.prebuiltSupported && (
              <Button variant="secondary" size="xs" loading={busyKey === 'install_agent'} onClick={() => runAction('install_agent', () => api.runtime({ action: 'install_agent' }))}>
                {t('installAgent')}
              </Button>
            )}
            <Button variant="outline" size="xs" loading={busyKey === 'reuse'} onClick={() => runAction('reuse', () => api.runtime({ action: 'reuse_standalone' }))}>
              {t('reuseStandalone')}
            </Button>
            {sidecar.running && (
              <Button variant="secondary" size="xs" loading={busyKey === 'install_core'} onClick={() => runAction('install_core', () => api.runtime({ action: 'install_core' }))}>
                {t('installCore')}
              </Button>
            )}
            <Button variant="outline" size="xs" loading={busyKey === 'probe_mcp'} onClick={() => runAction('probe_mcp', () => api.runtime({ action: 'probe_mcp' }))}>
              {t('probeMcp')}
            </Button>
            <Button variant="secondary" size="xs" loading={busyKey === 'reconnect_mcp'} onClick={() => runAction('reconnect_mcp', () => api.runtime({ action: 'reconnect_mcp' }))}>
              {t('reconnectMcp')}
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setClearCacheOpen(true)}>
              {t('clearCache')}
            </Button>
          </div>
        </div>
      </details>

      <details className="omnimux-social-disclosure" open={Boolean(team.signedIn)}>
        <summary>
          <span className="omnimux-social-row">
            <span>{t('envTeamAndExtTitle')}</span>
            <span className="omnimux-social-muted-tag">
              {team.signedIn ? (team.email || t('teamSignedInFallback')) : t('statusStopped')}
            </span>
          </span>
        </summary>
        <div className="omnimux-social-disclosure-body">
          {sidecarStopped && (
            <div className="omnimux-social-subline">{t('runtimeStoppedZeroHint')}</div>
          )}
          <div className="omnimux-social-kv-list">
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('blocklistsTitle')}</span>
              <span className="omnimux-social-kv-v">{sidecarStopped ? '—' : blocklists.length}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('extensionsCountLabel')}</span>
              <span className="omnimux-social-kv-v">{sidecarStopped ? '—' : extensions.length}</span>
            </div>
          </div>
          {!team.signedIn ? (
            <div className="omnimux-social-kv-list">
              <InputField value={teamUrl} placeholder={t('teamServerLabel')} onChange={(e) => setTeamUrl(e.target.value)} aria-label={t('teamServerLabel')} />
              <InputField value={teamEmail} placeholder={t('teamEmailLabel')} onChange={(e) => setTeamEmail(e.target.value)} aria-label={t('teamEmailLabel')} />
              <InputField type="password" value={teamPassword} placeholder={t('teamPasswordLabel')} onChange={(e) => setTeamPassword(e.target.value)} aria-label={t('teamPasswordLabel')} />
              <div>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={!teamUrl.trim() || !teamEmail.trim() || !teamPassword}
                  loading={busyKey === 'team_login'}
                  onClick={() => runAction('team_login', () => api.teamLogin({ serverUrl: teamUrl, email: teamEmail, password: teamPassword }))}
                >
                  {t('teamLogin')}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button variant="outline" size="sm" onClick={() => setDisconnectOpen(true)}>
                {t('teamDisconnect')}
              </Button>
            </div>
          )}
        </div>
      </details>

      <ModalDialog
        open={addProfileOpen}
        onClose={() => {
          if (busyKey !== 'add_profile') setAddProfileOpen(false)
        }}
        title={t('addProfile')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={busyKey === 'add_profile'} onClick={() => setAddProfileOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!sidecar.running || !newProfileName.trim()}
              loading={busyKey === 'add_profile'}
              onClick={async () => {
                const ok = await runAction('add_profile', async () => {
                  await api.upsertProfile({ name: newProfileName.trim() })
                  setNewProfileName('')
                })
                if (ok) setAddProfileOpen(false)
              }}
            >
              {t('addProfile')}
            </Button>
          </div>
        }
      >
        <InputField
          id={`${baseId}-profile-name`}
          label={t('colProfile')}
          value={newProfileName}
          placeholder={t('profileNamePlaceholder')}
          onChange={(e) => setNewProfileName(e.target.value)}
          aria-label={t('profileNamePlaceholder')}
        />
      </ModalDialog>

      <ModalDialog
        open={proxyModalOpen}
        onClose={() => {
          if (busyKey !== 'save_proxy') {
            setProxyModalOpen(false)
            setEditingProxy(null)
            setProxyFieldErrors({})
          }
        }}
        title={editingProxy ? t('proxyEdit') : t('addProxy')}
        footer={
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              disabled={busyKey === 'save_proxy'}
              onClick={() => {
                setProxyModalOpen(false)
                setEditingProxy(null)
                setProxyFieldErrors({})
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!sidecar.running}
              loading={busyKey === 'save_proxy'}
              onClick={() => void handleSaveProxy()}
            >
              {editingProxy ? t('proxySaveEdit') : t('addProxy')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <InputField
            id={`${baseId}-proxy-name`}
            label={t('proxyNamePlaceholder')}
            value={proxyName}
            placeholder={t('proxyNamePlaceholder')}
            onChange={(e) => setProxyName(e.target.value)}
            aria-label={t('proxyNamePlaceholder')}
          />
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-proxy-kind`}>{t('proxyKindLabel')}</label>
            <DropdownSelect
              id={`${baseId}-proxy-kind`}
              value={proxyKind}
              options={proxyKindOptions}
              onChange={setProxyKind}
              aria-label={t('proxyKindLabel')}
            />
          </div>
          <div className="omnimux-social-field-group">
            <InputField
              id={`${baseId}-proxy-host`}
              label={t('proxyHostPlaceholder')}
              value={proxyHost}
              placeholder={t('proxyHostPlaceholder')}
              aria-invalid={Boolean(proxyFieldErrors.host) || undefined}
              onChange={(e) => {
                setProxyHost(e.target.value)
                if (proxyFieldErrors.host) {
                  setProxyFieldErrors((prev) => ({ ...prev, host: undefined }))
                }
              }}
              aria-label={t('proxyHostPlaceholder')}
            />
            {proxyFieldErrors.host && (
              <div className="omnimux-social-field-error" role="alert">{proxyFieldErrors.host}</div>
            )}
          </div>
          <div className="omnimux-social-field-group">
            <InputField
              id={`${baseId}-proxy-port`}
              label={t('proxyPortPlaceholder')}
              value={proxyPort}
              placeholder={t('proxyPortPlaceholder')}
              aria-invalid={Boolean(proxyFieldErrors.port) || undefined}
              onChange={(e) => {
                setProxyPort(e.target.value)
                if (proxyFieldErrors.port) {
                  setProxyFieldErrors((prev) => ({ ...prev, port: undefined }))
                }
              }}
              aria-label={t('proxyPortPlaceholder')}
            />
            {proxyFieldErrors.port && (
              <div className="omnimux-social-field-error" role="alert">{proxyFieldErrors.port}</div>
            )}
          </div>
          <InputField
            id={`${baseId}-proxy-user`}
            label={t('proxyUserPlaceholder')}
            value={proxyUser}
            placeholder={t('proxyUserPlaceholder')}
            onChange={(e) => setProxyUser(e.target.value)}
            aria-label={t('proxyUserPlaceholder')}
          />
          <InputField
            id={`${baseId}-proxy-pass`}
            label={t('proxyPassPlaceholder')}
            type="password"
            value={proxyPass}
            placeholder={t('proxyPassPlaceholder')}
            onChange={(e) => setProxyPass(e.target.value)}
            aria-label={t('proxyPassPlaceholder')}
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={pathsOpen}
        onClose={() => {
          if (busyKey !== 'paths') setPathsOpen(false)
        }}
        title={t('configurePaths')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={busyKey === 'paths'} onClick={() => setPathsOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={busyKey === 'paths'}
              onClick={async () => {
                const ok = await runAction('paths', () =>
                  api.configurePaths({
                    agentPath: agentPathInput.trim() || null,
                    corePath: corePathInput.trim() || null,
                    confirm: true,
                  }),
                )
                if (ok) setPathsOpen(false)
              }}
            >
              {t('save')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-agent-path`}>{t('pathAgentLabel')}</label>
            <div className="omnimux-social-row">
              <InputField id={`${baseId}-agent-path`} value={agentPathInput} onChange={(e) => setAgentPathInput(e.target.value)} aria-label={t('pathAgentLabel')} />
              <Button variant="outline" size="sm" onClick={() => pickFile(setAgentPathInput, 'file', t('pathAgentLabel'))}>
                {t('browse')}
              </Button>
            </div>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-core-path`}>{t('pathCoreLabel')}</label>
            <div className="omnimux-social-row">
              <InputField id={`${baseId}-core-path`} value={corePathInput} onChange={(e) => setCorePathInput(e.target.value)} aria-label={t('pathCoreLabel')} />
              <Button variant="outline" size="sm" onClick={() => pickFile(setCorePathInput, 'directory', t('pathCoreLabel'))}>
                {t('browse')}
              </Button>
            </div>
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={clearCacheOpen}
        onClose={() => {
          if (busyKey !== 'clear_cache') setClearCacheOpen(false)
        }}
        title={t('clearCache')}
        message={t('confirmClearCache')}
        confirmVariant="danger"
        confirmLabel={t('clearCache')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'clear_cache'}
        onConfirm={async () => {
          const ok = await runAction('clear_cache', () => api.runtime({ action: 'clear_cache', confirm: true }))
          if (ok) setClearCacheOpen(false)
        }}
      />

      <ConfirmModal
        open={Boolean(deleteProxyTarget)}
        onClose={() => {
          if (busyKey !== 'del_proxy') setDeleteProxyTarget(null)
        }}
        title={t('proxyDelete')}
        message={t('confirmDeleteProxyDesc')}
        confirmVariant="danger"
        confirmLabel={t('proxyDelete')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'del_proxy'}
        onConfirm={async () => {
          const target = deleteProxyTarget
          if (!target) return
          const ok = await runAction('del_proxy', () => api.deleteProxy({ proxyId: target.id, confirm: true }))
          if (ok) {
            setProxyResults((prev) => {
              if (!(target.id in prev)) return prev
              const next = { ...prev }
              delete next[target.id]
              return next
            })
            setDeleteProxyTarget(null)
          }
        }}
      />

      <ConfirmModal
        open={disconnectOpen}
        onClose={() => {
          if (busyKey !== 'team_disconnect') setDisconnectOpen(false)
        }}
        title={t('teamDisconnect')}
        message={t('confirmDisconnectDesc')}
        confirmVariant="danger"
        confirmLabel={t('teamDisconnect')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'team_disconnect'}
        onConfirm={async () => {
          const ok = await runAction('team_disconnect', () => api.teamSync({ action: 'disconnect', confirm: true }))
          if (ok) setDisconnectOpen(false)
        }}
      />

      <LocalDeviceConnectModal
        open={deviceConnectOpen}
        onClose={() => setDeviceConnectOpen(false)}
        toolchain={deviceToolchain}
        onNotify={notify}
        onConnected={() => reloadAll({ silent: true })}
        t={t}
      />

      <ModalDialog
        open={Boolean(editingDevice)}
        onClose={() => {
          if (busyKey !== 'dev_edit') setEditingDevice(null)
        }}
        title={t('deviceNameLabel')}
        footer={(
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={busyKey === 'dev_edit'} onClick={() => setEditingDevice(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={busyKey === 'dev_edit'}
              onClick={async () => {
                if (!editingDevice) return
                const ok = await runAction('dev_edit', () =>
                  api.updateDevice(editingDevice.id, {
                    name: deviceEditName.trim() || editingDevice.name,
                    networkNote: deviceEditNetNote.trim() || null,
                    exitTag: deviceEditExitTag.trim() || null,
                  }),
                )
                if (ok) setEditingDevice(null)
              }}
            >
              {t('save')}
            </Button>
          </div>
        )}
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-edit-dev-name`}>{t('deviceNameLabel')}</label>
            <InputField
              id={`${baseId}-edit-dev-name`}
              value={deviceEditName}
              onChange={(e) => setDeviceEditName(e.target.value)}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-edit-dev-note`}>{t('deviceNetworkNoteLabel')}</label>
            <InputField
              id={`${baseId}-edit-dev-note`}
              value={deviceEditNetNote}
              placeholder={t('deviceNetworkNotePlaceholder')}
              onChange={(e) => setDeviceEditNetNote(e.target.value)}
            />
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-edit-dev-tag`}>{t('deviceExitTagLabel')}</label>
            <InputField
              id={`${baseId}-edit-dev-tag`}
              value={deviceEditExitTag}
              placeholder={t('deviceExitTagPlaceholder')}
              onChange={(e) => setDeviceEditExitTag(e.target.value)}
            />
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(deleteDeviceTarget)}
        onClose={() => {
          if (busyKey !== 'del_device') setDeleteDeviceTarget(null)
        }}
        title={t('deviceDeleteConfirmTitle')}
        confirmVariant="danger"
        confirmLabel={t('proxyDelete')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'del_device'}
        onConfirm={async () => {
          const target = deleteDeviceTarget
          if (!target) return
          const ok = await runAction('del_device', () =>
            api.deleteDevice(target.id, true, { detachAccounts: detachAccountsOnDelete }),
          )
          if (ok) setDeleteDeviceTarget(null)
        }}
      >
        <div className="omnimux-social-kv-list">
          <p className="omnimux-social-subline">{t('deviceDeleteConfirmDesc')}</p>
          {Number(deleteDeviceTarget?.boundAccountCount || 0) > 0 && (
            <div className="omnimux-social-inline-switch-wrap">
              <span>
                {t('deviceDeleteDetachLabel').replace('{n}', String(deleteDeviceTarget.boundAccountCount))}
              </span>
              <Button
                variant="ghost"
                size="xs"
                staticScale
                className="omnimux-social-switch"
                role="switch"
                aria-checked={detachAccountsOnDelete}
                aria-label={t('deviceDeleteDetachLabel').replace('{n}', String(deleteDeviceTarget.boundAccountCount))}
                onClick={() => setDetachAccountsOnDelete((v) => !v)}
              >
                <span className="omnimux-social-switch-thumb" />
              </Button>
            </div>
          )}
        </div>
      </ConfirmModal>
    </>
  )
}
