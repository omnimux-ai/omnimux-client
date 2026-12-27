import { useEffect, useId, useState } from 'react'
import { Badge, Button, ConfirmModal, copyToClipboard, DropdownSelect, InputField, ModalDialog } from 'dsh-ui-kit'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { parseProxyLine } from '../engine/proxy-parser.js'
import { api } from './api.js'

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

  const [agentPathInput, setAgentPathInput] = useState(overview?.config?.agentPath || '')
  const [corePathInput, setCorePathInput] = useState(overview?.config?.corePath || '')
  const [newProfileName, setNewProfileName] = useState('')
  const [proxyName, setProxyName] = useState('')
  const [proxyKind, setProxyKind] = useState('http')
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('')
  const [proxyUser, setProxyUser] = useState('')
  const [proxyPass, setProxyPass] = useState('')
  const [proxySmartInput, setProxySmartInput] = useState('')
  const [proxySmartError, setProxySmartError] = useState('')
  const [bulkProxyOpen, setBulkProxyOpen] = useState(false)
  const [bulkProxyText, setBulkProxyText] = useState('')
  const [bulkProxyPreview, setBulkProxyPreview] = useState(null)
  const [bulkProxyError, setBulkProxyError] = useState('')
  const [proxyFieldErrors, setProxyFieldErrors] = useState({})
  const [proxyResults, setProxyResults] = useState({})
  const [allowLocalSniff, setAllowLocalSniff] = useState(false)
  const [sniffHint, setSniffHint] = useState('')
  const [sniffIsError, setSniffIsError] = useState(false)
  const [configProfileTarget, setConfigProfileTarget] = useState(null)
  const [personas, setPersonas] = useState([])
  const [cfgPersonaId, setCfgPersonaId] = useState('')
  const [cfgMemoryGb, setCfgMemoryGb] = useState('')
  const [cfgCores, setCfgCores] = useState('')
  const [cfgCanvas, setCfgCanvas] = useState('')
  const [cfgScreenMode, setCfgScreenMode] = useState('real')
  const [cfgUiLocale, setCfgUiLocale] = useState('')
  const [previewResult, setPreviewResult] = useState(null)
  const [previewError, setPreviewError] = useState('')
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
      setBulkProxyOpen(false)
      setConfigProfileTarget(null)
      setEditingProxy(null)
      setClearCacheOpen(false)
      setDeleteProxyTarget(null)
      setDisconnectOpen(false)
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
    setProxySmartInput('')
    setProxySmartError('')
    setProxyFieldErrors({})
    setAllowLocalSniff(false)
    setSniffHint('')
    setSniffIsError(false)
    setProxyModalOpen(true)
  }

  const applySmartProxyParse = (rawValue) => {
    const raw = String(rawValue ?? proxySmartInput).trim()
    if (!raw) {
      setProxySmartError('')
      return
    }
    const parsed = parseProxyLine(raw, { defaultProtocol: proxyKind })
    if (!parsed.ok || !parsed.proxy) {
      setProxySmartError(parsed.error || t('proxySmartParseFailed'))
      return
    }
    const px = parsed.proxy
    setProxySmartError('')
    setProxyKind(px.kind === 'socks5' ? 'socks5' : 'http')
    setProxyHost(px.host)
    setProxyPort(String(px.port))
    setProxyUser(px.username || '')
    setProxyPass(px.password || '')
    setProxyName(px.name && px.name !== `${px.host}:${px.port}` ? px.name : '')
    setProxyFieldErrors({})
  }

  const openBulkProxyModal = () => {
    setBulkProxyText('')
    setBulkProxyPreview(null)
    setBulkProxyError('')
    setBulkProxyOpen(true)
  }

  const handlePreviewBulkProxies = async () => {
    if (!bulkProxyText.trim()) {
      setBulkProxyError(t('proxyBulkEmptyError'))
      setBulkProxyPreview(null)
      return
    }
    setBusyKey('parse_proxies')
    setBulkProxyError('')
    try {
      const res = await api.parseProxies({ text: bulkProxyText, defaultProtocol: 'http' })
      setBulkProxyPreview(res)
    } catch (err) {
      setBulkProxyPreview(null)
      setBulkProxyError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleImportBulkProxies = async () => {
    if (!bulkProxyText.trim()) {
      setBulkProxyError(t('proxyBulkEmptyError'))
      return
    }
    setBusyKey('import_proxies')
    setBulkProxyError('')
    try {
      const res = await api.importProxies({ text: bulkProxyText, defaultProtocol: 'http' })
      const importedCount = Number(res?.importedCount ?? 0)
      const failCount = Array.isArray(res?.errors) ? res.errors.length : 0
      await reloadAll({ silent: true })
      if (importedCount === 0 && failCount === 0) {
        setBulkProxyError(t('proxyBulkNoValidError'))
        return
      }
      if (failCount > 0) {
        notify(
          t('proxyBulkPartialError')
            .replace('{ok}', String(importedCount))
            .replace('{fail}', String(failCount)),
          true,
        )
      }
      setBulkProxyOpen(false)
      setBulkProxyText('')
      setBulkProxyPreview(null)
    } catch (err) {
      setBulkProxyError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      setBusyKey(null)
    }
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
    setAllowLocalSniff(false)
    setSniffHint('')
    setSniffIsError(false)
    setProxyModalOpen(true)
  }

  const normalizedProxyHost = proxyHost.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const isLoopbackProxyHost =
    normalizedProxyHost === '127.0.0.1' ||
    normalizedProxyHost === 'localhost' ||
    normalizedProxyHost === '::1'

  const handleSniffProxy = async () => {
    const trimmedHost = proxyHost.trim()
    const portNum = Number(proxyPort.trim())
    if (!trimmedHost || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setSniffHint(t('proxyPortInvalid'))
      setSniffIsError(true)
      return
    }
    if (isLoopbackProxyHost && !allowLocalSniff) {
      setSniffHint(t('proxySniffLoopbackBlocked'))
      setSniffIsError(true)
      return
    }
    setBusyKey('sniff_proxy')
    setSniffHint('')
    setSniffIsError(false)
    try {
      const res = await api.sniffProxy({
        host: trimmedHost,
        port: portNum,
        ...(isLoopbackProxyHost && allowLocalSniff ? { allowLocalLoopback: true } : {}),
      })
      if (res?.kind === 'http' || res?.kind === 'socks5') {
        setProxyKind(res.kind)
        setSniffHint('')
        setSniffIsError(false)
      } else {
        setSniffHint(t('proxySniffUnknown'))
        setSniffIsError(true)
      }
    } catch (err) {
      setSniffHint(err instanceof Error ? err.message : t('errorOperation'))
      setSniffIsError(true)
    } finally {
      setBusyKey(null)
    }
  }

  const buildOverridesPayload = () => {
    const base =
      configProfileTarget?.overrides && typeof configProfileTarget.overrides === 'object' && !Array.isArray(configProfileTarget.overrides)
        ? { ...configProfileTarget.overrides }
        : {}
    if (cfgMemoryGb) base.memory_gb = Number(cfgMemoryGb)
    else delete base.memory_gb
    if (cfgCores) base.cores = Number(cfgCores)
    else delete base.cores
    if (cfgCanvas === 'real' || cfgCanvas === 'noise') base.canvas = cfgCanvas
    else delete base.canvas
    if (cfgScreenMode === '1920x1080') {
      base.screen = { width: 1920, height: 1080, device_pixel_ratio: 2 }
    } else if (cfgScreenMode === 'keep_custom' && configProfileTarget?.overrides?.screen) {
      base.screen = configProfileTarget.overrides.screen
    } else {
      delete base.screen
    }
    if (cfgUiLocale.trim()) base.ui_locale = cfgUiLocale.trim()
    else delete base.ui_locale
    return base
  }

  const openProfileConfigModal = async (prof) => {
    const target = prof || { id: '', name: '' }
    setConfigProfileTarget(target)
    setCfgPersonaId(target.persona_id || target.persona || '')
    const ov = target.overrides && typeof target.overrides === 'object' ? target.overrides : {}
    setCfgMemoryGb(ov.memory_gb ? String(ov.memory_gb) : '')
    setCfgCores(ov.cores ? String(ov.cores) : '')
    setCfgCanvas(ov.canvas === 'real' || ov.canvas === 'noise' ? ov.canvas : '')
    const isPreset1080 = Boolean(
      ov.screen &&
      ov.screen.width === 1920 &&
      ov.screen.height === 1080 &&
      ov.screen.device_pixel_ratio === 2,
    )
    setCfgScreenMode(isPreset1080 ? '1920x1080' : ov.screen ? 'keep_custom' : 'real')
    setCfgUiLocale(typeof ov.ui_locale === 'string' ? ov.ui_locale : '')
    setPreviewResult(null)
    setPreviewError('')
    try {
      const res = await api.listPersonas()
      const list = Array.isArray(res?.personas) ? res.personas : []
      setPersonas(list)
      if (!target.persona_id && !target.persona && list[0]?.id) {
        setCfgPersonaId(list[0].id)
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : t('errorOperation'))
    }
  }

  const handleSuggestPersona = async () => {
    setBusyKey('suggest_persona')
    setPreviewError('')
    try {
      const res = await api.suggestPersona()
      const suggestedId = res?.suggestion?.personaId
      if (suggestedId) setCfgPersonaId(suggestedId)
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleRunPreview = async () => {
    setBusyKey('preview_profile')
    setPreviewError('')
    try {
      const res = await api.previewProfile({
        ...(configProfileTarget?.id ? { profileId: configProfileTarget.id } : {}),
        ...(cfgPersonaId ? { persona_id: cfgPersonaId } : {}),
        overrides: buildOverridesPayload(),
        isNew: !configProfileTarget?.id,
      })
      setPreviewResult(res)
    } catch (err) {
      setPreviewResult(null)
      setPreviewError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleSaveProfileConfig = async () => {
    if (!configProfileTarget?.id) return
    const ok = await runAction('save_profile_cfg', () =>
      api.upsertProfile({
        id: configProfileTarget.id,
        ...(cfgPersonaId ? { persona_id: cfgPersonaId } : {}),
        overrides: buildOverridesPayload(),
      }),
    )
    if (ok) setConfigProfileTarget(null)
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
      setBulkProxyOpen(false)
      setConfigProfileTarget(null)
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
      const ipPurity = raw?.ipPurity || result.ipPurity || null
      const exitIpUsage = raw?.exitIpUsage || null
      const suggestedKind = raw?.suggestedKind || result.suggested_kind || null
      const reason = ok ? null : String(result.error || result.message || raw?.error || raw?.message || t('errorOperation'))
      setProxyResults((prev) => ({
        ...prev,
        [px.id]: { ok, ms, ip, ipPurity, exitIpUsage, suggestedKind, reason },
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
            <h2 className="omnimux-social-card-title">{t('proxiesTitle')}</h2>
            {!sidecarStopped && <span className="omnimux-social-muted-tag">{proxies.length}</span>}
          </span>
          <div className="omnimux-social-row">
            <Button variant="secondary" size="sm" disabled={!sidecar.running} onClick={openBulkProxyModal}>
              {t('proxyBulkImportBtn')}
            </Button>
            <Button variant="primary" size="sm" disabled={!sidecar.running} onClick={openAddProxyModal}>
              {t('addProxy')}
            </Button>
          </div>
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
                        probe.ok ? (
                          <span
                            className="omnimux-social-muted-tag omnimux-social-table-num"
                            data-proxy-probe={px.id}
                            title={probe.ip || undefined}
                          >
                            {probeText}
                          </span>
                        ) : (
                          <span
                            className="omnimux-social-net-pill"
                            data-tone="error"
                            data-proxy-probe={px.id}
                            title={probe.reason || undefined}
                          >
                            {probeText}
                          </span>
                        )
                      )}
                      {probe?.ok && probe.ipPurity?.kind && (
                        <Badge
                          variant={probe.ipPurity.isDatacenter ? 'warning' : probe.ipPurity.kind === 'unknown' ? 'neutral' : 'success'}
                          data-proxy-purity={px.id}
                        >
                          {t(
                            probe.ipPurity.kind === 'mobile'
                              ? 'riskPurityMobile'
                              : probe.ipPurity.kind === 'residential'
                                ? 'riskPurityResidential'
                                : probe.ipPurity.kind === 'residential_isp'
                                  ? 'riskPurityResidentialIsp'
                                  : probe.ipPurity.kind === 'datacenter'
                                    ? 'riskPurityDatacenter'
                                    : 'riskPurityUnknown',
                          ).replace('{score}', String(probe.ipPurity.score ?? 0))}
                        </Badge>
                      )}
                      {probe?.ok && probe.exitIpUsage && (
                        probe.exitIpUsage.samePlatformConflict ? (
                          <Badge variant="error" data-proxy-usage={px.id}>
                            {t('proxyExitSamePlatWarn').replace('{count}', String(probe.exitIpUsage.samePlatformCount ?? probe.exitIpUsage.accountCount))}
                          </Badge>
                        ) : probe.exitIpUsage.used ? (
                          <Badge variant="warning" data-proxy-usage={px.id}>
                            {t('proxyExitUsedWarn').replace('{count}', String(probe.exitIpUsage.accountCount))}
                          </Badge>
                        ) : (
                          <Badge variant="success" data-proxy-usage={px.id}>
                            {t('proxyExitUnique')}
                          </Badge>
                        )
                      )}
                      {probe?.suggestedKind && probe.suggestedKind !== String(px.kind || 'http').toLowerCase() && (
                        <Badge variant="warning" data-proxy-suggested-kind={px.id}>
                          {t('proxySuggestedKindBadge').replace('{kind}', String(probe.suggestedKind).toUpperCase())}
                        </Badge>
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
                <div className="omnimux-social-row">
                  <Button
                    variant="ghost"
                    size="xs"
                    data-profile-configure-btn={prof.id}
                    onClick={() => void openProfileConfigModal(prof)}
                  >
                    {t('profileConfigureBtn')}
                  </Button>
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
          {!editingProxy && (
            <div className="omnimux-social-proxy-smart-box">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-proxy-smart`}>
                {t('proxySmartPasteLabel')}
              </label>
              <div className="omnimux-social-proxy-smart-row">
                <InputField
                  id={`${baseId}-proxy-smart`}
                  value={proxySmartInput}
                  placeholder={t('proxySmartPastePlaceholder')}
                  onChange={(e) => {
                    setProxySmartInput(e.target.value)
                    if (proxySmartError) setProxySmartError('')
                  }}
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData('text')
                    if (pasted) {
                      setTimeout(() => applySmartProxyParse(pasted), 0)
                    }
                  }}
                  aria-label={t('proxySmartPasteLabel')}
                />
                <Button variant="secondary" size="sm" onClick={() => applySmartProxyParse()}>
                  {t('proxySmartParseBtn')}
                </Button>
              </div>
              {proxySmartError && (
                <div className="omnimux-social-field-error" role="alert">{proxySmartError}</div>
              )}
            </div>
          )}
          <InputField
            id={`${baseId}-proxy-name`}
            label={t('proxyNameLabel')}
            value={proxyName}
            placeholder={t('proxyNamePlaceholder')}
            onChange={(e) => setProxyName(e.target.value)}
            aria-label={t('proxyNameLabel')}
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
              label={t('proxyHostLabel')}
              value={proxyHost}
              placeholder={t('proxyHostPlaceholder')}
              aria-invalid={Boolean(proxyFieldErrors.host) || undefined}
              onChange={(e) => {
                setProxyHost(e.target.value)
                if (proxyFieldErrors.host) {
                  setProxyFieldErrors((prev) => ({ ...prev, host: undefined }))
                }
              }}
              aria-label={t('proxyHostLabel')}
            />
            {proxyFieldErrors.host && (
              <div className="omnimux-social-field-error" role="alert">{proxyFieldErrors.host}</div>
            )}
          </div>
          <div className="omnimux-social-field-group">
            <InputField
              id={`${baseId}-proxy-port`}
              label={t('proxyPortLabel')}
              value={proxyPort}
              placeholder={t('proxyPortPlaceholder')}
              aria-invalid={Boolean(proxyFieldErrors.port) || undefined}
              onChange={(e) => {
                setProxyPort(e.target.value)
                if (proxyFieldErrors.port) {
                  setProxyFieldErrors((prev) => ({ ...prev, port: undefined }))
                }
              }}
              aria-label={t('proxyPortLabel')}
            />
            {proxyFieldErrors.port && (
              <div className="omnimux-social-field-error" role="alert">{proxyFieldErrors.port}</div>
            )}
          </div>
          <InputField
            id={`${baseId}-proxy-user`}
            label={t('proxyUserLabel')}
            value={proxyUser}
            placeholder={t('proxyUserPlaceholder')}
            onChange={(e) => setProxyUser(e.target.value)}
            aria-label={t('proxyUserLabel')}
          />
          <InputField
            id={`${baseId}-proxy-pass`}
            label={t('proxyPassLabel')}
            type="password"
            value={proxyPass}
            placeholder={t('proxyPassPlaceholder')}
            onChange={(e) => setProxyPass(e.target.value)}
            aria-label={t('proxyPassLabel')}
          />
          {isLoopbackProxyHost && (
            <label className="omnimux-social-check-inline" data-proxy-loopback-optin="true">
              <input
                type="checkbox"
                checked={allowLocalSniff}
                onChange={(e) => {
                  setAllowLocalSniff(e.target.checked)
                  if (sniffHint) setSniffHint('')
                }}
              />
              <span>{t('proxySniffLoopbackLabel')}</span>
            </label>
          )}
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              size="sm"
              data-proxy-sniff-btn="true"
              disabled={!sidecar.running}
              loading={busyKey === 'sniff_proxy'}
              onClick={() => void handleSniffProxy()}
            >
              {t('proxySniffBtn')}
            </Button>
            {sniffHint && (
              <span className={sniffIsError ? 'omnimux-social-field-error' : 'omnimux-social-subline'} role={sniffIsError ? 'alert' : undefined}>
                {sniffHint}
              </span>
            )}
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={Boolean(configProfileTarget)}
        onClose={() => {
          if (busyKey !== 'save_profile_cfg' && busyKey !== 'preview_profile') {
            setConfigProfileTarget(null)
          }
        }}
        title={t('profileConfigTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              disabled={busyKey === 'save_profile_cfg'}
              onClick={() => setConfigProfileTarget(null)}
            >
              {t('cancel')}
            </Button>
            {configProfileTarget?.id && (
              <Button
                variant="primary"
                disabled={!sidecar.running}
                loading={busyKey === 'save_profile_cfg'}
                onClick={() => void handleSaveProfileConfig()}
              >
                {t('profileSaveConfigBtn')}
              </Button>
            )}
          </div>
        }
      >
        <div className="omnimux-social-preview-grid" data-profile-preview-modal="true">
          <div className="omnimux-social-kv-list">
            <div className="omnimux-social-field-group">
              <div className="omnimux-social-field-head">
                <label className="omnimux-social-field-label" htmlFor={`${baseId}-cfg-persona`}>
                  {t('profilePersonaLabel')}
                </label>
                <Button
                  variant="secondary"
                  size="xs"
                  data-profile-suggest-btn="true"
                  loading={busyKey === 'suggest_persona'}
                  onClick={() => void handleSuggestPersona()}
                >
                  {t('profileSuggestPersonaBtn')}
                </Button>
              </div>
              <DropdownSelect
                id={`${baseId}-cfg-persona`}
                value={cfgPersonaId}
                options={personas.map((p) => ({
                  value: p.id,
                  label: `${p.id}${p.os ? ` (${p.os})` : ''}`,
                }))}
                onChange={setCfgPersonaId}
                aria-label={t('profilePersonaLabel')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-cfg-mem`}>
                {t('profileOverrideMemoryLabel')}
              </label>
              <DropdownSelect
                id={`${baseId}-cfg-mem`}
                value={cfgMemoryGb}
                options={[
                  { value: '', label: t('profileOverrideDefault') },
                  { value: '4', label: '4 GB' },
                  { value: '8', label: '8 GB' },
                  { value: '16', label: '16 GB' },
                ]}
                onChange={setCfgMemoryGb}
                aria-label={t('profileOverrideMemoryLabel')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-cfg-cores`}>
                {t('profileOverrideCoresLabel')}
              </label>
              <DropdownSelect
                id={`${baseId}-cfg-cores`}
                value={cfgCores}
                options={[
                  { value: '', label: t('profileOverrideDefault') },
                  { value: '4', label: '4' },
                  { value: '8', label: '8' },
                  { value: '12', label: '12' },
                ]}
                onChange={setCfgCores}
                aria-label={t('profileOverrideCoresLabel')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-cfg-canvas`}>
                {t('profileOverrideCanvasLabel')}
              </label>
              <DropdownSelect
                id={`${baseId}-cfg-canvas`}
                value={cfgCanvas}
                options={[
                  { value: '', label: t('profileOverrideDefault') },
                  { value: 'real', label: t('profileOverrideCanvasReal') },
                  { value: 'noise', label: t('profileOverrideCanvasNoise') },
                ]}
                onChange={setCfgCanvas}
                aria-label={t('profileOverrideCanvasLabel')}
              />
            </div>
            <div className="omnimux-social-field-group">
              <label className="omnimux-social-field-label" htmlFor={`${baseId}-cfg-screen`}>
                {t('profileOverrideScreenLabel')}
              </label>
              <DropdownSelect
                id={`${baseId}-cfg-screen`}
                value={cfgScreenMode}
                options={[
                  { value: 'real', label: t('profileOverrideScreenReal') },
                  ...(configProfileTarget?.overrides?.screen &&
                  !(
                    configProfileTarget.overrides.screen.width === 1920 &&
                    configProfileTarget.overrides.screen.height === 1080 &&
                    configProfileTarget.overrides.screen.device_pixel_ratio === 2
                  )
                    ? [{
                        value: 'keep_custom',
                        label: `${configProfileTarget.overrides.screen.width}x${configProfileTarget.overrides.screen.height} @${configProfileTarget.overrides.screen.device_pixel_ratio}x`,
                      }]
                    : []),
                  { value: '1920x1080', label: t('profileOverrideScreen1080') },
                ]}
                onChange={setCfgScreenMode}
                aria-label={t('profileOverrideScreenLabel')}
              />
            </div>
            <InputField
              id={`${baseId}-cfg-locale`}
              label={t('profileOverrideLocaleLabel')}
              value={cfgUiLocale}
              placeholder={t('profileOverrideLocalePlaceholder')}
              onChange={(e) => setCfgUiLocale(e.target.value)}
              aria-label={t('profileOverrideLocaleLabel')}
            />
            <div className="omnimux-social-row">
              <Button
                variant="primary"
                size="sm"
                data-profile-preview-run-btn="true"
                disabled={!sidecar.running}
                loading={busyKey === 'preview_profile'}
                onClick={() => void handleRunPreview()}
              >
                {t('profilePreviewRunBtn')}
              </Button>
              <span className="omnimux-social-subline">{t('profilePreviewHint')}</span>
            </div>
            {previewError && (
              <div className="omnimux-social-field-error" role="alert">{previewError}</div>
            )}
          </div>

          <div className="omnimux-social-preview-panel">
            {previewResult ? (
              <>
                <div className="omnimux-social-row">
                  {Array.isArray(previewResult.warnings) && previewResult.warnings.length > 0 ? (
                    previewResult.warnings.map((w) => (
                      <Badge
                        key={w.id}
                        variant={w.level === 'high' ? 'error' : w.level === 'warn' ? 'warning' : 'info'}
                      >
                        {w.message}
                      </Badge>
                    ))
                  ) : (
                    <Badge variant="success">{t('profilePreviewSafe')}</Badge>
                  )}
                </div>
                {Array.isArray(previewResult.preview?.problems) && previewResult.preview.problems.length > 0 && (
                  <div className="omnimux-social-field-error" role="alert">
                    {previewResult.preview.problems.join('; ')}
                  </div>
                )}
                <div className="omnimux-social-kv-list">
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewPlatform')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">{previewResult.preview?.platform || '—'}</span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewGpu')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">{previewResult.preview?.gpu_renderer || '—'}</span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewScreen')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">{previewResult.preview?.screen || t('profileOverrideScreenReal')}</span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewHw')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">
                      {`${previewResult.preview?.device_memory ?? '—'} GB / ${previewResult.preview?.hardware_concurrency ?? '—'}`}
                    </span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewTimezone')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">{previewResult.preview?.timezone || '—'}</span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewLanguages')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">
                      {Array.isArray(previewResult.preview?.languages) ? previewResult.preview.languages.join(', ') : '—'}
                    </span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewWebrtc')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">{previewResult.preview?.webrtc || '—'}</span>
                  </div>
                  <div className="omnimux-social-kv">
                    <span className="omnimux-social-kv-k">{t('profilePreviewCanvas')}</span>
                    <span className="omnimux-social-kv-v omnimux-social-mono">
                      {previewResult.preview?.noise?.canvas === false || previewResult.overrides?.canvas === 'real'
                        ? t('profileOverrideCanvasReal')
                        : previewResult.preview?.noise?.canvas === true || previewResult.overrides?.canvas === 'noise'
                          ? t('profileOverrideCanvasNoise')
                          : t('profileOverrideDefault')}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="omnimux-social-subline">{t('profilePreviewEmpty')}</div>
            )}
          </div>
        </div>
      </ModalDialog>

      <ModalDialog
        open={bulkProxyOpen}
        onClose={() => {
          if (busyKey !== 'import_proxies' && busyKey !== 'parse_proxies') {
            setBulkProxyOpen(false)
          }
        }}
        title={t('proxyBulkImportTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              disabled={busyKey === 'import_proxies' || busyKey === 'parse_proxies'}
              onClick={() => setBulkProxyOpen(false)}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={!sidecar.running || !bulkProxyText.trim() || (bulkProxyPreview && (bulkProxyPreview.items?.length || 0) === 0)}
              loading={busyKey === 'import_proxies'}
              onClick={() => void handleImportBulkProxies()}
            >
              {bulkProxyPreview
                ? t('proxyBulkConfirmBtn').replace('{n}', String(bulkProxyPreview.items?.length || 0))
                : t('proxyBulkImportBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label" htmlFor={`${baseId}-proxy-bulk-text`}>
              {t('proxyBulkImportLabel')}
            </label>
            <textarea
              id={`${baseId}-proxy-bulk-text`}
              className="omnimux-social-textarea omnimux-social-mono"
              rows={6}
              value={bulkProxyText}
              placeholder={t('proxyBulkImportPlaceholder')}
              onChange={(e) => {
                setBulkProxyText(e.target.value)
                setBulkProxyPreview(null)
                if (bulkProxyError) setBulkProxyError('')
              }}
            />
          </div>
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              size="sm"
              disabled={!bulkProxyText.trim()}
              loading={busyKey === 'parse_proxies'}
              onClick={() => void handlePreviewBulkProxies()}
            >
              {t('proxyBulkPreviewBtn')}
            </Button>
          </div>
          {bulkProxyError && (
            <div className="omnimux-social-field-error" role="alert">{bulkProxyError}</div>
          )}
          {bulkProxyPreview && (
            <>
              <div className="omnimux-social-proxy-preview-summary">
                <Badge variant="success">
                  {t('proxyBulkValidCount').replace('{n}', String(bulkProxyPreview.summary?.valid || 0))}
                </Badge>
                <Badge variant="warning">
                  {t('proxyBulkDupCount').replace(
                    '{n}',
                    String((bulkProxyPreview.summary?.duplicateInBatch || 0) + (bulkProxyPreview.summary?.duplicateExisting || 0)),
                  )}
                </Badge>
                <Badge variant="error">
                  {t('proxyBulkErrCount').replace('{n}', String(bulkProxyPreview.summary?.invalid || 0))}
                </Badge>
              </div>
              <div className="omnimux-social-proxy-preview-list">
                {(bulkProxyPreview.items || []).map((item) => (
                  <div key={`ok-${item.lineNumber}-${item.host}-${item.port}`} className="omnimux-social-proxy-preview-row">
                    <div className="omnimux-social-proxy-preview-main omnimux-social-mono">
                      {`#${item.lineNumber} ${item.preview}`}
                    </div>
                    <div className="omnimux-social-row">
                      {item.sameEndpointWarning && <Badge variant="warning">{t('proxyBulkEndpointWarn')}</Badge>}
                      <Badge variant="success">{t('proxyBulkStatusValid')}</Badge>
                    </div>
                  </div>
                ))}
                {(bulkProxyPreview.duplicates || []).map((dup) => (
                  <div key={`dup-${dup.lineNumber}-${dup.key}`} className="omnimux-social-proxy-preview-row">
                    <div className="omnimux-social-proxy-preview-main omnimux-social-mono">
                      {`#${dup.lineNumber} ${dup.preview}`}
                    </div>
                    <Badge variant="warning">
                      {dup.reason === 'existing_duplicate' ? t('proxyBulkStatusDupExisting') : t('proxyBulkStatusDupBatch')}
                    </Badge>
                  </div>
                ))}
                {(bulkProxyPreview.errors || []).map((errItem) => (
                  <div key={`err-${errItem.lineNumber}`} className="omnimux-social-proxy-preview-row">
                    <div className="omnimux-social-proxy-preview-main omnimux-social-mono">
                      {`#${errItem.lineNumber} ${errItem.rawPreview} (${errItem.error})`}
                    </div>
                    <Badge variant="error">{t('proxyBulkStatusError')}</Badge>
                  </div>
                ))}
              </div>
            </>
          )}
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







    </>
  )
}
