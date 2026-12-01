import { useEffect, useState } from 'react'
import { Badge, Button, ConfirmModal, InputField, ModalDialog } from 'dsh-ui-kit'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { api } from './api.js'

export function EnvironmentPanel({ overview, t, onNotify, onOverviewChanged }) {
  const [busyAction, setBusyAction] = useState(null)
  const [pathsOpen, setPathsOpen] = useState(false)
  const [clearCacheOpen, setClearCacheOpen] = useState(false)
  const [agentPathInput, setAgentPathInput] = useState(overview?.config?.agentPath || '')
  const [corePathInput, setCorePathInput] = useState(overview?.config?.corePath || '')

  useEffect(() => {
    setAgentPathInput(overview?.config?.agentPath || '')
    setCorePathInput(overview?.config?.corePath || '')
  }, [overview?.config?.agentPath, overview?.config?.corePath])

  const sidecar = overview?.sidecar || {}
  const platform = overview?.platform || {}
  const agent = overview?.agent || {}
  const core = overview?.core || {}
  const widevine = overview?.widevine || {}
  const mcp = overview?.mcp || {}
  const installer = overview?.installer || {}

  const runRuntime = async (action, payload = {}, busyKey = action) => {
    setBusyAction(busyKey)
    try {
      await api.runtime({ action, ...payload })
      await onOverviewChanged()
      return true
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
      await Promise.resolve(onOverviewChanged({ silent: true })).catch(() => {})
      return false
    } finally {
      setBusyAction(null)
    }
  }

  const pickPath = async (setter, mode, title) => {
    const picked = await requestFilePicker(
      { mode, title },
      async () => ({ ok: false, status: 503, body: { path: null } }),
    )
    if (picked?.ok && picked.body?.path) {
      setter(picked.body.path)
    }
  }

  const formatMb = (bytes) => (Number.isFinite(bytes) && bytes > 0 ? (bytes / (1024 * 1024)).toFixed(1) : '0.0')

  const agentDownloading = installer.agent?.status === 'downloading'
  const coreDownloading = installer.core?.status === 'downloading'
  const agentInstallActive = agentDownloading || installer.agent?.status === 'extracting'
  const coreInstallActive =
    coreDownloading ||
    installer.core?.status === 'extracting' ||
    Boolean(installer.ipcCoreDownload?.running)

  let activeProgress = null
  let activeProgressLabel = null
  if (agentInstallActive) {
    const prog = installer.agent.progress
    const hasTotal = Number.isFinite(prog?.totalBytes) && prog.totalBytes > 0
    activeProgress = installer.agent.status === 'extracting' ? 100 : prog?.percent ?? 0
    activeProgressLabel =
      installer.agent.status === 'extracting'
        ? t('extractingAgent')
        : hasTotal
          ? `${t('downloadingAgent')} ${activeProgress}% (${formatMb(prog.downloadedBytes)} / ${formatMb(prog.totalBytes)} MB)`
          : `${t('downloadingAgent')} (${formatMb(prog?.downloadedBytes)} MB)`
  } else if (installer.core?.status === 'downloading' || installer.core?.status === 'extracting') {
    const prog = installer.core.progress
    const hasTotal = Number.isFinite(prog?.totalBytes) && prog.totalBytes > 0
    activeProgress = installer.core.status === 'extracting' ? 100 : prog?.percent ?? 0
    activeProgressLabel =
      installer.core.status === 'extracting'
        ? t('extractingCore')
        : hasTotal
          ? `${t('downloadingCore')} ${activeProgress}% (${formatMb(prog.downloadedBytes)} / ${formatMb(prog.totalBytes)} MB)`
          : `${t('downloadingCore')} (${formatMb(prog?.downloadedBytes)} MB)`
  } else if (installer.ipcCoreDownload?.running) {
    const dl = installer.ipcCoreDownload
    activeProgress = dl.total > 0 ? Math.min(100, Math.round((dl.downloaded / dl.total) * 100)) : 50
    activeProgressLabel = dl.total > 0
      ? `${t('downloadingCore')} ${activeProgress}% (${formatMb(dl.downloaded)} / ${formatMb(dl.total)} MB)`
      : `${t('downloadingCore')} (${formatMb(dl.downloaded)} MB)`
  }

  const pathsUnchanged =
    agentPathInput.trim() === String(overview?.config?.agentPath || '').trim() &&
    corePathInput.trim() === String(overview?.config?.corePath || '').trim()

  return (
    <>
      <div className="omnimux-pibrowse-two-col">
        <div className="omnimux-pibrowse-card">
          <div className="omnimux-pibrowse-card-head">
            <h2 className="omnimux-pibrowse-card-title">{t('envSidecarTitle')}</h2>
            <Badge variant={sidecar.running ? 'success' : sidecar.state === 'error' ? 'error' : 'neutral'}>
              {sidecar.running ? t('statusRunningOpt') : sidecar.state === 'error' ? t('statusError') : t('statusStopped')}
            </Badge>
          </div>
          <div className="omnimux-pibrowse-kv-list">
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('envPlatformLabel')}</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {platform.targetKey || 'unknown'}{platform.prebuiltSupported ? '' : t('noPrebuiltNote')}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('envServiceStatusLabel')}</span>
              <span className="omnimux-pibrowse-kv-v">
                {sidecar.running ? t('statusRunningOpt') : t('statusStopped')}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('envDataDirLabel')}</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {overview?.paths?.dataDir || '—'}
              </span>
            </div>
          </div>

          <div className="omnimux-pibrowse-row">
            {sidecar.running ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busyAction === 'restart'}
                  onClick={() => runRuntime('restart')}
                >
                  {t('restartSidecar')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  loading={busyAction === 'stop'}
                  onClick={() => runRuntime('stop', { stopProfiles: true })}
                >
                  {t('stopSidecar')}
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                size="sm"
                disabled={!agent.installed}
                loading={busyAction === 'start'}
                onClick={() => runRuntime('start')}
              >
                {t('startSidecar')}
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setClearCacheOpen(true)}>
              {t('clearCache')}
            </Button>
          </div>
        </div>

        <div className="omnimux-pibrowse-card">
          <div className="omnimux-pibrowse-card-head">
            <h2 className="omnimux-pibrowse-card-title">{t('envBinariesTitle')}</h2>
            <Badge variant="info">
              {overview?.upstream?.releaseTag || 'v0.5.5'} / Chromium {overview?.upstream?.chromiumVersion || '157.0.8103.39'}
            </Badge>
          </div>

          <div className="omnimux-pibrowse-kv-list">
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('envAgentComponent')}</span>
              <span className="omnimux-pibrowse-kv-v">
                {agent.installed ? (
                  <Badge variant="success">{t('installedBadge')}</Badge>
                ) : (
                  <Badge variant="neutral">{t('notInstalledBadge')}</Badge>
                )}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('envCoreComponent')}</span>
              <span className="omnimux-pibrowse-kv-v">
                {core.installed ? (
                  <Badge variant="success">{t('installedBadge')}</Badge>
                ) : (
                  <Badge variant="neutral">{t('notInstalledBadge')}</Badge>
                )}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('envDrmComponent')}</span>
              <span className="omnimux-pibrowse-kv-v">
                {widevine.available ? (
                  <Badge variant="success">{t('drmReadyBadge')}</Badge>
                ) : (
                  <Badge variant="warning">{t('drmMissingBadge')}</Badge>
                )}
              </span>
            </div>
          </div>

          {activeProgress !== null && (
            <div className="omnimux-pibrowse-field">
              {activeProgressLabel && <div className="omnimux-pibrowse-muted omnimux-pibrowse-mono">{activeProgressLabel}</div>}
              <div className="omnimux-pibrowse-progress-track" role="progressbar" aria-valuenow={activeProgress} aria-valuemin={0} aria-valuemax={100}>
                <div
                  className="omnimux-pibrowse-progress-fill"
                  style={{ '--pb-progress': Math.max(0, Math.min(100, Number(activeProgress) || 0)) / 100 }}
                />
              </div>
            </div>
          )}

          <div className="omnimux-pibrowse-row">
            {platform.prebuiltSupported && (
              <>
                <Button
                  variant={agent.installed ? 'secondary' : 'primary'}
                  size="sm"
                  disabled={agentInstallActive}
                  loading={busyAction === 'install_agent' || agentInstallActive}
                  onClick={() => runRuntime('install_agent', { background: true })}
                >
                  {t('downloadAgent')}
                </Button>
                {agentDownloading && (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={busyAction === 'cancel_agent'}
                    onClick={() => runRuntime('cancel_install', { target: 'agent' }, 'cancel_agent')}
                  >
                    {t('cancelDownload')}
                  </Button>
                )}
                <Button
                  variant={agent.installed && !core.installed ? 'primary' : 'outline'}
                  size="sm"
                  disabled={!agent.installed || coreInstallActive}
                  loading={busyAction === 'install_core' || coreInstallActive}
                  onClick={() => runRuntime('install_core', { background: true })}
                >
                  {t('downloadCore')}
                </Button>
                {coreDownloading && (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={busyAction === 'cancel_core'}
                    onClick={() => runRuntime('cancel_install', { target: 'core' }, 'cancel_core')}
                  >
                    {t('cancelDownload')}
                  </Button>
                )}
              </>
            )}
            {agent.standaloneCandidate && !agent.installed && (
              <Button
                variant="secondary"
                size="sm"
                loading={busyAction === 'reuse_standalone'}
                onClick={() => runRuntime('reuse_standalone')}
              >
                {t('reuseStandalone')}
              </Button>
            )}
            <Button
              variant={platform.prebuiltSupported ? 'outline' : 'primary'}
              size="sm"
              onClick={() => setPathsOpen(true)}
            >
              {t('manualPaths')}
            </Button>
          </div>
        </div>
      </div>

      <div className="omnimux-pibrowse-card">
        <div className="omnimux-pibrowse-card-head">
          <h2 className="omnimux-pibrowse-card-title">{t('envMcpTitle')}</h2>
          <Badge variant={mcp.registered ? 'success' : 'neutral'}>
            {mcp.registered
              ? `${t('envRegisteredToolsPrefix')}${mcp.mountedToolsCount || 0}${t('envRegisteredToolsSuffix')}`
              : t('envBridgeIdle')}
          </Badge>
        </div>
        <div className="omnimux-pibrowse-kv-list">
          <div className="omnimux-pibrowse-kv">
            <span className="omnimux-pibrowse-kv-k">{t('envAutomationBridge')}</span>
            <span className="omnimux-pibrowse-kv-v">
              {mcp.expectedToolsCount || 19}
            </span>
          </div>
          <div className="omnimux-pibrowse-kv">
            <span className="omnimux-pibrowse-kv-k">{t('envHostToolsLabel')}</span>
            <span className="omnimux-pibrowse-kv-v">{t('envHostToolsSummary')}</span>
          </div>
          <div className="omnimux-pibrowse-kv">
            <span className="omnimux-pibrowse-kv-k">{t('envMacPermLabel')}</span>
            <span className="omnimux-pibrowse-kv-v">{t('envMacPermGuidance')}</span>
          </div>
        </div>
        <div className="omnimux-pibrowse-row">
          <Button variant="secondary" size="sm" loading={busyAction === 'probe_mcp'} onClick={() => runRuntime('probe_mcp')}>
            {t('probeMcp')}
          </Button>
          <Button variant="outline" size="sm" loading={busyAction === 'restart_mcp'} onClick={() => runRuntime('restart_mcp')}>
            {t('restartMcp')}
          </Button>
        </div>

        <details className="omnimux-pibrowse-details">
          <summary>{t('technicalDetails')}</summary>
          <div className="omnimux-pibrowse-kv-list">
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">Sidecar PID</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {sidecar.running && sidecar.pid ? String(sidecar.pid) : '—'}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">FURY_SOCKET</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {overview?.paths?.socketPath || '—'}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">fury-agent</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {agent.installed ? `${agent.source} (${agent.path})` : '—'}
              </span>
            </div>
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">FURY_CORE</span>
              <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">
                {core.installed ? `${core.source} (${core.path})` : '—'}
              </span>
            </div>
          </div>
          {Array.isArray(sidecar.recentLogs) && sidecar.recentLogs.length > 0 && (
            <pre className="omnimux-pibrowse-log">
              {sidecar.recentLogs.map((l) => `[${l.ts}] ${l.stream}: ${l.message}`).join('\n')}
            </pre>
          )}
        </details>
      </div>

      <ModalDialog
        open={pathsOpen}
        onClose={() => setPathsOpen(false)}
        title={t('manualPaths')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setPathsOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={pathsUnchanged}
              loading={busyAction === 'configure_paths'}
              onClick={async () => {
                const ok = await runRuntime('configure_paths', {
                  agentPath: agentPathInput.trim() || null,
                  corePath: corePathInput.trim() || null,
                  confirm: true,
                })
                if (ok) setPathsOpen(false)
              }}
            >
              {t('savePaths')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <div className="omnimux-pibrowse-input-row">
            <div className="omnimux-pibrowse-input-flex">
              <InputField
                label={t('agentBinaryLabel')}
                value={agentPathInput}
                onChange={(e) => setAgentPathInput(e.target.value)}
                placeholder="/Applications/PiBrowse.app/Contents/MacOS/fury-agent"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => pickPath(setAgentPathInput, 'file', t('pickAgentTitle'))}
            >
              {t('chooseFile')}
            </Button>
          </div>
          <div className="omnimux-pibrowse-input-row">
            <div className="omnimux-pibrowse-input-flex">
              <InputField
                label={t('coreBinaryLabel')}
                value={corePathInput}
                onChange={(e) => setCorePathInput(e.target.value)}
                placeholder="/path/to/Fury.app/Contents/MacOS/Fury"
              />
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => pickPath(setCorePathInput, 'file', t('pickCoreTitle'))}
            >
              {t('choosePath')}
            </Button>
          </div>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={clearCacheOpen}
        onClose={() => setClearCacheOpen(false)}
        title={t('clearCache')}
        message={t('clearCacheMsg')}
        confirmLabel={t('clearCache')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyAction === 'clear_cache'}
        onConfirm={async () => {
          const ok = await runRuntime('clear_cache', { confirm: true })
          if (ok) setClearCacheOpen(false)
        }}
      />
    </>
  )
}
