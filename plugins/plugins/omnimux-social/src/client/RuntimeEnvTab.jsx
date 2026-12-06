import { useEffect, useState } from 'react'
import { Badge, Button, ConfirmModal, DropdownSelect, InputField, ModalDialog } from 'dsh-ui-kit'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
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
  profiles,
  proxies,
  blocklists,
  extensions,
  bootstrapping = false,
  onAutoSetup,
  onCancelSetup,
  t,
  notify,
  reloadAll,
}) {
  const [busyKey, setBusyKey] = useState(null)
  const [pathsOpen, setPathsOpen] = useState(false)
  const [addProfileOpen, setAddProfileOpen] = useState(false)
  const [addProxyOpen, setAddProxyOpen] = useState(false)
  const [clearCacheOpen, setClearCacheOpen] = useState(false)
  const [deleteProxyTarget, setDeleteProxyTarget] = useState(null)
  const [disconnectOpen, setDisconnectOpen] = useState(false)

  const [agentPathInput, setAgentPathInput] = useState(overview?.config?.agentPath || '')
  const [corePathInput, setCorePathInput] = useState(overview?.config?.corePath || '')
  const [newProfileName, setNewProfileName] = useState('')
  const [proxyKind, setProxyKind] = useState('http')
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('')
  const [proxyUser, setProxyUser] = useState('')
  const [proxyPass, setProxyPass] = useState('')
  const [teamUrl, setTeamUrl] = useState(overview?.team?.configuredServerUrl || '')
  const [teamEmail, setTeamEmail] = useState('')
  const [teamPassword, setTeamPassword] = useState('')

  useEffect(() => {
    setAgentPathInput(overview?.config?.agentPath || '')
    setCorePathInput(overview?.config?.corePath || '')
    if (overview?.team?.configuredServerUrl) setTeamUrl(overview.team.configuredServerUrl)
  }, [overview?.config?.agentPath, overview?.config?.corePath, overview?.team?.configuredServerUrl])

  const sidecar = overview?.sidecar || {}
  const platform = overview?.platform || {}
  const agent = overview?.agent || {}
  const core = overview?.core || {}
  const widevine = overview?.widevine || {}
  const mcp = overview?.mcp || {}
  const team = overview?.team || {}
  const autoStartEnabled = Boolean(overview?.config?.autoStartSidecar)
  const agentInst = overview?.installer?.agent
  const coreInst = overview?.installer?.core
  const agentSourceLabel = agent.installed ? formatBinarySource(agent.source, t) : null
  const coreSourceLabel = core.installed ? formatBinarySource(core.source, t) : null
  const canDownloadAgent = agentInst?.status === 'downloading'
  const canDownloadCore = coreInst?.status === 'downloading'
  const isDownloadingOrExtracting =
    ['downloading', 'extracting'].includes(agentInst?.status) ||
    ['downloading', 'extracting'].includes(coreInst?.status)
  const activePct =
    canDownloadAgent
      ? agentInst?.progress?.percent
      : canDownloadCore
        ? coreInst?.progress?.percent
        : null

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

        {isDownloadingOrExtracting && (
          <div className="omnimux-social-notice-col">
            <span className="omnimux-social-subline">
              {`${canDownloadAgent ? t('downloadingAgent') : canDownloadCore ? t('downloadingCore') : t('statusPreparing')}${typeof activePct === 'number' ? ` ${activePct}%` : ''}`}
            </span>
            <div className="omnimux-social-progress-track">
              <div className="omnimux-social-progress-fill" style={{ '--social-progress': (activePct ?? 15) / 100 }} />
            </div>
          </div>
        )}

        <div className="omnimux-social-row">
          {platform.prebuiltSupported && (!agent.installed || !core.installed) && (
            <Button variant="primary" size="sm" loading={bootstrapping || busyKey === 'auto_setup'} onClick={() => void (onAutoSetup ? onAutoSetup() : runAction('auto_setup', () => api.runtime({ action: 'ensure_ready', autoInstall: true, force: true })))}>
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
            <Button variant={agent.installed && core.installed ? 'primary' : 'secondary'} size="sm" loading={busyKey === 'start'} onClick={() => runAction('start', () => api.runtime({ action: 'start' }))}>
              {t('startSidecar')}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setPathsOpen(true)}>
            {t('configurePaths')}
          </Button>
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('proxiesTitle')}</h2>
            <span className="omnimux-social-muted-tag">{proxies.length}</span>
          </span>
          <Button variant="primary" size="sm" disabled={!sidecar.running} onClick={() => setAddProxyOpen(true)}>
            {t('addProxy')}
          </Button>
        </div>
        {proxies.length > 0 && (
          <div className="omnimux-social-item-list">
            {proxies.map((px) => (
              <div key={px.id} className="omnimux-social-list-row">
                <div>
                  <div className="omnimux-social-card-title">{px.name || `${px.host}:${px.port}`}</div>
                  <div className="omnimux-social-subline omnimux-social-mono">
                    {`${px.kind || 'http'}://${px.host}:${px.port}${px.last_country ? ` (${px.last_country} ${px.last_ip || ''})` : ''}`}
                  </div>
                </div>
                <div className="omnimux-social-row">
                  <Button variant="secondary" size="xs" loading={busyKey === `chk_${px.id}`} onClick={() => runAction(`chk_${px.id}`, () => api.checkProxy({ proxyId: px.id }))}>
                    {t('proxyCheck')}
                  </Button>
                  <Button variant="ghost" size="xs" onClick={() => setDeleteProxyTarget(px)}>
                    {t('proxyDelete')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('profilesTitle')}</h2>
            <span className="omnimux-social-muted-tag">{profiles.length}</span>
          </span>
          <Button variant="secondary" size="sm" disabled={!sidecar.running} onClick={() => setAddProfileOpen(true)}>
            {t('addProfile')}
          </Button>
        </div>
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
              {`MCP ${mcp.liveToolsCount ?? 0} / ${mcp.expectedToolsCount ?? 19}`}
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
              <span className="omnimux-social-kv-v omnimux-social-mono">{`${mcp.liveToolsCount ?? 0} / ${mcp.expectedToolsCount ?? 19}`}</span>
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
          <div className="omnimux-social-kv-list">
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('blocklistsTitle')}</span>
              <span className="omnimux-social-kv-v">{blocklists.length}</span>
            </div>
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('extensionsCountLabel')}</span>
              <span className="omnimux-social-kv-v">{extensions.length}</span>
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
        onClose={() => setAddProfileOpen(false)}
        title={t('addProfile')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setAddProfileOpen(false)}>{t('cancel')}</Button>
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
          label={t('colProfile')}
          value={newProfileName}
          placeholder={t('profileNamePlaceholder')}
          onChange={(e) => setNewProfileName(e.target.value)}
          aria-label={t('profileNamePlaceholder')}
        />
      </ModalDialog>

      <ModalDialog
        open={addProxyOpen}
        onClose={() => setAddProxyOpen(false)}
        title={t('addProxy')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setAddProxyOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!sidecar.running || !proxyHost.trim() || !proxyPort.trim()}
              loading={busyKey === 'add_proxy'}
              onClick={async () => {
                const ok = await runAction('add_proxy', async () => {
                  await api.upsertProxy({
                    kind: proxyKind,
                    host: proxyHost.trim(),
                    port: Number(proxyPort),
                    username: proxyUser || undefined,
                    password: proxyPass || undefined,
                  })
                  setProxyHost('')
                  setProxyPort('')
                  setProxyUser('')
                  setProxyPass('')
                })
                if (ok) setAddProxyOpen(false)
              }}
            >
              {t('addProxy')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('proxyKindLabel')}</label>
            <DropdownSelect
              value={proxyKind}
              options={proxyKindOptions}
              onChange={setProxyKind}
              aria-label={t('proxyKindLabel')}
            />
          </div>
          <InputField label={t('proxyHostPlaceholder')} value={proxyHost} placeholder={t('proxyHostPlaceholder')} onChange={(e) => setProxyHost(e.target.value)} aria-label={t('proxyHostPlaceholder')} />
          <InputField label={t('proxyPortPlaceholder')} value={proxyPort} placeholder={t('proxyPortPlaceholder')} onChange={(e) => setProxyPort(e.target.value)} aria-label={t('proxyPortPlaceholder')} />
          <InputField label={t('proxyUserPlaceholder')} value={proxyUser} placeholder={t('proxyUserPlaceholder')} onChange={(e) => setProxyUser(e.target.value)} aria-label={t('proxyUserPlaceholder')} />
          <InputField label={t('proxyPassPlaceholder')} type="password" value={proxyPass} placeholder={t('proxyPassPlaceholder')} onChange={(e) => setProxyPass(e.target.value)} aria-label={t('proxyPassPlaceholder')} />
        </div>
      </ModalDialog>

      <ModalDialog
        open={pathsOpen}
        onClose={() => setPathsOpen(false)}
        title={t('configurePaths')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setPathsOpen(false)}>{t('cancel')}</Button>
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
            <label className="omnimux-social-field-label">{t('pathAgentLabel')}</label>
            <div className="omnimux-social-row">
              <InputField value={agentPathInput} onChange={(e) => setAgentPathInput(e.target.value)} aria-label={t('pathAgentLabel')} />
              <Button variant="outline" size="sm" onClick={() => pickFile(setAgentPathInput, 'file', t('pathAgentLabel'))}>
                {t('browse')}
              </Button>
            </div>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('pathCoreLabel')}</label>
            <div className="omnimux-social-row">
              <InputField value={corePathInput} onChange={(e) => setCorePathInput(e.target.value)} aria-label={t('pathCoreLabel')} />
              <Button variant="outline" size="sm" onClick={() => pickFile(setCorePathInput, 'directory', t('pathCoreLabel'))}>
                {t('browse')}
              </Button>
            </div>
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={clearCacheOpen}
        onClose={() => setClearCacheOpen(false)}
        title={t('clearCache')}
        message={t('confirmClearCache')}
        confirmVariant="danger"
        confirmLabel={t('clearCache')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'clear_cache'}
        onConfirm={() => {
          setClearCacheOpen(false)
          void runAction('clear_cache', () => api.runtime({ action: 'clear_cache', confirm: true }))
        }}
      />

      <ConfirmModal
        open={Boolean(deleteProxyTarget)}
        onClose={() => setDeleteProxyTarget(null)}
        title={t('proxyDelete')}
        message={t('confirmDeleteProxyDesc')}
        confirmVariant="danger"
        confirmLabel={t('proxyDelete')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'del_proxy'}
        onConfirm={() => {
          const target = deleteProxyTarget
          setDeleteProxyTarget(null)
          if (target) void runAction('del_proxy', () => api.deleteProxy({ proxyId: target.id, confirm: true }))
        }}
      />

      <ConfirmModal
        open={disconnectOpen}
        onClose={() => setDisconnectOpen(false)}
        title={t('teamDisconnect')}
        message={t('confirmDisconnectDesc')}
        confirmVariant="danger"
        confirmLabel={t('teamDisconnect')}
        cancelLabel={t('cancel')}
        confirmLoading={busyKey === 'team_disconnect'}
        onConfirm={() => {
          setDisconnectOpen(false)
          void runAction('team_disconnect', () => api.teamSync({ action: 'disconnect', confirm: true }))
        }}
      />
    </>
  )
}
