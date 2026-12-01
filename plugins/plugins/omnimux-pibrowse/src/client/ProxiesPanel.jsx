import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  InputField,
  ModalDialog,
} from 'dsh-ui-kit'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { api } from './api.js'

function extractDiagnosticSteps(result) {
  if (!result || typeof result !== 'object') return []
  const rawList = result.steps ?? result.stages ?? result.checks
  if (Array.isArray(rawList)) {
    return rawList.map((entry, idx) => ({
      name: String(entry?.stage || entry?.name || entry?.step || `#${idx + 1}`),
      ok: typeof entry?.ok === 'boolean' ? entry.ok : entry?.status === 'ok' || entry?.passed === true,
      detail: String(entry?.detail || entry?.message || entry?.error || (entry?.latencyMs != null ? `${entry.latencyMs}ms` : '')),
    }))
  }
  if (result.stages && typeof result.stages === 'object' && !Array.isArray(result.stages)) {
    return Object.entries(result.stages).map(([name, val]) => ({
      name,
      ok: typeof val === 'boolean' ? val : Boolean(val?.ok ?? val?.passed),
      detail: typeof val === 'object' && val !== null ? String(val.message || val.error || val.latencyMs || '') : '',
    }))
  }
  return []
}

export function ProxiesPanel({ overview, t, onNotify, onOverviewChanged, onOpenEnv }) {
  const [proxies, setProxies] = useState([])
  const [geoipPath, setGeoipPath] = useState('')
  const [blocklists, setBlocklists] = useState([])
  const [activeBlocklist, setActiveBlocklist] = useState('')
  const [blocklistContent, setBlocklistContent] = useState('')
  const [savedBlocklistContent, setSavedBlocklistContent] = useState('')
  const [busyId, setBusyId] = useState(null)

  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [mmdbOpen, setMmdbOpen] = useState(false)
  const [mmdbInput, setMmdbInput] = useState('')
  const [newBlOpen, setNewBlOpen] = useState(false)
  const [newBlName, setNewBlName] = useState('')
  const [diagModal, setDiagModal] = useState(null)
  const [deleteProxyTarget, setDeleteProxyTarget] = useState(null)
  const [deleteBlOpen, setDeleteBlOpen] = useState(false)
  const [pendingDiscardAction, setPendingDiscardAction] = useState(null)

  const sidecarRunning = Boolean(overview?.sidecar?.running)
  const blocklistDirty = activeBlocklist
    ? blocklistContent !== savedBlocklistContent
    : blocklistContent.trim().length > 0

  const loadData = useCallback(async () => {
    if (!overview?.sidecar?.running) {
      setProxies([])
      setBlocklists([])
      return
    }
    try {
      const [pxRes, blRes] = await Promise.all([
        api.listProxies(),
        api.listBlocklists().catch((err) => {
          onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          return { blocklists: [] }
        }),
      ])
      setProxies(Array.isArray(pxRes?.proxies) ? pxRes.proxies : [])
      setGeoipPath(pxRes?.geoip?.configuredPath || '')
      setMmdbInput(pxRes?.geoip?.configuredPath || '')
      const blList = Array.isArray(blRes?.blocklists) ? blRes.blocklists : []
      setBlocklists(blList)
      if (!activeBlocklist && blList.length > 0) {
        const firstName = typeof blList[0] === 'string' ? blList[0] : blList[0]?.name
        if (firstName) {
          setActiveBlocklist(firstName)
          const detail = await api.getBlocklist(firstName).catch((err) => {
            onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
            return null
          })
          const text = String(detail?.blocklist?.content ?? detail?.blocklist ?? '')
          setBlocklistContent(text)
          setSavedBlocklistContent(text)
        }
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    }
  }, [overview?.sidecar?.running, activeBlocklist, onNotify, t])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const commitSelectBlocklist = async (name) => {
    setActiveBlocklist(name)
    if (!name) {
      setBlocklistContent('')
      setSavedBlocklistContent('')
      return
    }
    try {
      const res = await api.getBlocklist(name)
      const text = String(res?.blocklist?.content ?? res?.blocklist ?? '')
      setBlocklistContent(text)
      setSavedBlocklistContent(text)
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    }
  }

  const requestSelectBlocklist = (name) => {
    if (name === activeBlocklist) return
    if (blocklistDirty) {
      setPendingDiscardAction({ type: 'select', name })
      return
    }
    void commitSelectBlocklist(name)
  }

  const requestNewBlocklist = () => {
    if (blocklistDirty) {
      setPendingDiscardAction({ type: 'new' })
      return
    }
    setNewBlOpen(true)
  }

  const blocklistOptions = useMemo(() => {
    const items = []
    for (const item of blocklists) {
      const name = typeof item === 'string' ? item : item?.name
      if (name) items.push({ value: name, label: name })
    }
    return items
  }, [blocklists])

  const isAllowOnly = /(?:^|\n)\s*@allow-only\b/.test(blocklistContent)

  const handlePickMmdb = async () => {
    const picked = await requestFilePicker(
      { mode: 'file', title: t('pickMmdbTitle') },
      async () => ({ ok: false, status: 503, body: { path: null } }),
    )
    if (picked?.ok && picked.body?.path) {
      setMmdbInput(picked.body.path)
    }
    setMmdbOpen(true)
  }

  const handleSaveMmdb = async () => {
    setBusyId('mmdb')
    try {
      await api.runtime({ action: 'configure_paths', geoipPath: mmdbInput.trim() || null })
      setMmdbOpen(false)
      await Promise.all([loadData(), onOverviewChanged()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleImportProxies = async () => {
    if (!importText.trim()) return
    setBusyId('import')
    try {
      await api.importProxies({ text: importText })
      setImportOpen(false)
      setImportText('')
      await Promise.all([loadData(), onOverviewChanged()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleProxyProbe = async (proxy, action) => {
    setBusyId(`${action}:${proxy.id}`)
    try {
      const res = await api.checkProxy({ proxyId: proxy.id, action })
      if (action === 'diagnose') {
        setDiagModal({ proxy, result: res?.result ?? res })
      }
      await loadData()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleSaveBlocklist = async () => {
    if (!activeBlocklist) {
      setNewBlOpen(true)
      return
    }
    setBusyId('save-bl')
    try {
      await api.manageBlocklists({ action: 'save', name: activeBlocklist, content: blocklistContent })
      setSavedBlocklistContent(blocklistContent)
      await loadData()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleCreateBlocklist = async () => {
    const trimmed = newBlName.trim()
    if (!trimmed) {
      onNotify(t('enterRulesetName'), true)
      return
    }
    setBusyId('new-bl')
    try {
      const nextContent = blocklistContent || ''
      await api.manageBlocklists({ action: 'save', name: trimmed, content: nextContent })
      setActiveBlocklist(trimmed)
      setSavedBlocklistContent(nextContent)
      setNewBlName('')
      setNewBlOpen(false)
      await loadData()
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  const handleStartSidecar = async () => {
    setBusyId('start-sidecar')
    try {
      await api.runtime({ action: 'start' })
      await Promise.all([loadData(), onOverviewChanged()])
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyId(null)
    }
  }

  if (!sidecarRunning) {
    return (
      <EmptyState
        compact
        title={t('stoppedProxiesTitle')}
        action={
          overview?.agent?.installed ? (
            <Button variant="primary" size="sm" loading={busyId === 'start-sidecar'} onClick={handleStartSidecar}>
              {t('startSidecar')}
            </Button>
          ) : (
            <Button variant="primary" size="sm" onClick={onOpenEnv}>
              {t('goEnv')}
            </Button>
          )
        }
      />
    )
  }

  const diagSteps = extractDiagnosticSteps(diagModal?.result)
  const diagExitIp = diagModal?.result?.exitIp || diagModal?.result?.ip || diagModal?.result?.last_ip || null
  const diagOverallOk = typeof diagModal?.result?.ok === 'boolean' ? diagModal.result.ok : diagSteps.length > 0 && diagSteps.every((s) => s.ok)

  return (
    <>
      <div className="omnimux-pibrowse-card-head">
        <div className="omnimux-pibrowse-row">
          <h2 className="omnimux-pibrowse-card-title">{t('proxyPool')}</h2>
          <Badge variant={geoipPath ? 'success' : 'neutral'}>
            {geoipPath ? t('geoipEnabledBadge') : t('geoipUnsetBadge')}
          </Badge>
        </div>
        <div className="omnimux-pibrowse-row">
          <Button variant="outline" size="sm" onClick={handlePickMmdb}>
            {t('selectMmdb')}
          </Button>
          <Button variant="primary" size="sm" onClick={() => setImportOpen(true)}>
            {t('importProxies')}
          </Button>
        </div>
      </div>

      {proxies.length === 0 ? (
        <EmptyState
          compact
          title={t('emptyProxiesTitle')}
          action={
            <Button variant="primary" size="sm" onClick={() => setImportOpen(true)}>
              {t('importProxies')}
            </Button>
          }
        />
      ) : (
        <div className="omnimux-pibrowse-table-wrap">
          <table className="omnimux-pibrowse-table">
            <thead>
              <tr>
                <th>{t('colName')}</th>
                <th>{t('colEndpoint')}</th>
                <th>{t('colExitGeo')}</th>
                <th>{t('colCredRotate')}</th>
                <th>{t('colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {proxies.map((px) => (
                <tr key={px.id}>
                  <td><strong>{px.name || px.id}</strong></td>
                  <td className="omnimux-pibrowse-mono">
                    {px.url || `${px.kind || px.scheme || px.protocol || 'http'}://${px.host || ''}:${px.port || ''}`}
                  </td>
                  <td className="omnimux-pibrowse-mono">
                    {px.last_ip || px.exit_ip || px.ip || t('proxyNotChecked')}{' '}
                    {(px.last_country || px.country) ? `(${px.last_country || px.country})` : ''}{' '}
                    {px.last_timezone || px.timezone || ''}
                  </td>
                  <td>
                    <div className="omnimux-pibrowse-row">
                      {px.hasPassword && <Badge variant="neutral">{t('proxySavedCreds')}</Badge>}
                      {px.hasRotateUrl ? (
                        <Badge variant="info">{t('proxyRotatable')}</Badge>
                      ) : (
                        <span className="omnimux-pibrowse-muted">{t('proxyStaticExit')}</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="omnimux-pibrowse-row-nowrap">
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busyId === `check:${px.id}`}
                        onClick={() => handleProxyProbe(px, 'check')}
                      >
                        {t('checkProxy')}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        loading={busyId === `diagnose:${px.id}`}
                        onClick={() => handleProxyProbe(px, 'diagnose')}
                      >
                        {t('diagnoseProxy')}
                      </Button>
                      {px.hasRotateUrl && (
                        <Button
                          variant="outline"
                          size="sm"
                          loading={busyId === `rotate:${px.id}`}
                          onClick={() => handleProxyProbe(px, 'rotate')}
                        >
                          {t('rotateProxy')}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setDeleteProxyTarget(px)}
                      >
                        {t('deleteProxy')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="omnimux-pibrowse-card">
        <div className="omnimux-pibrowse-card-head">
          <div className="omnimux-pibrowse-row">
            <h2 className="omnimux-pibrowse-card-title">{t('blocklistsTitle')}</h2>
            <DropdownSelect
              aria-label={t('ariaSelectRuleset')}
              placeholder={t('selectRulesetPlaceholder')}
              value={activeBlocklist || undefined}
              options={blocklistOptions}
              onChange={requestSelectBlocklist}
            />
            {isAllowOnly && <Badge variant="info">{t('allowOnlyBadge')}</Badge>}
          </div>
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" size="sm" onClick={requestNewBlocklist}>
              {t('newBlocklist')}
            </Button>
            {activeBlocklist && (
              <Button variant="outline" size="sm" onClick={() => setDeleteBlOpen(true)}>
                {t('deleteBlocklist')}
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={!blocklistDirty}
              loading={busyId === 'save-bl'}
              onClick={handleSaveBlocklist}
            >
              {t('saveBlocklist')}
            </Button>
          </div>
        </div>
        <textarea
          className="omnimux-pibrowse-textarea"
          aria-label={t('rulesContentAria')}
          value={blocklistContent}
          onChange={(e) => setBlocklistContent(e.target.value)}
          placeholder={'@allow-only\n*.example.com'}
        />
      </div>

      <ModalDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title={t('importProxies')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setImportOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!importText.trim()}
              loading={busyId === 'import'}
              onClick={handleImportProxies}
            >
              {t('importProxiesSubmit')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-pibrowse-field">
          <span className="omnimux-pibrowse-label">{t('importHint')}</span>
          <textarea
            className="omnimux-pibrowse-textarea"
            aria-label={t('importListAria')}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="socks5://user:pass@proxy.example.com:1080"
          />
        </div>
      </ModalDialog>

      <ModalDialog
        open={mmdbOpen}
        onClose={() => setMmdbOpen(false)}
        title={t('selectMmdb')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setMmdbOpen(false)}>{t('cancel')}</Button>
            <Button variant="primary" loading={busyId === 'mmdb'} onClick={handleSaveMmdb}>
              {t('saveMmdb')}
            </Button>
          </div>
        }
      >
        <InputField
          label={t('mmdbPathLabel')}
          value={mmdbInput}
          onChange={(e) => setMmdbInput(e.target.value)}
          placeholder="/path/to/GeoLite2-City.mmdb"
        />
      </ModalDialog>

      <ModalDialog
        open={newBlOpen}
        onClose={() => setNewBlOpen(false)}
        title={t('newBlocklist')}
        footer={
          <div className="omnimux-pibrowse-row">
            <Button variant="outline" onClick={() => setNewBlOpen(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!newBlName.trim()}
              loading={busyId === 'new-bl'}
              onClick={handleCreateBlocklist}
            >
              {t('createBlocklistSubmit')}
            </Button>
          </div>
        }
      >
        <InputField
          label={t('rulesetNameLabel')}
          required
          value={newBlName}
          onChange={(e) => setNewBlName(e.target.value)}
          placeholder={t('rulesetNamePlaceholder')}
        />
      </ModalDialog>

      <ModalDialog
        open={Boolean(diagModal)}
        onClose={() => setDiagModal(null)}
        title={`${t('diagModalPrefix')}${diagModal?.proxy?.name || diagModal?.proxy?.id || ''}`}
        footer={
          <Button variant="primary" onClick={() => setDiagModal(null)}>
            {t('close')}
          </Button>
        }
      >
        <div className="omnimux-pibrowse-modal-stack">
          <div className="omnimux-pibrowse-kv-list">
            <div className="omnimux-pibrowse-kv">
              <span className="omnimux-pibrowse-kv-k">{t('diagOverall')}</span>
              <Badge variant={diagOverallOk ? 'success' : 'warning'}>
                {diagOverallOk ? t('diagStatusOk') : t('diagStatusFail')}
              </Badge>
            </div>
            {diagExitIp && (
              <div className="omnimux-pibrowse-kv">
                <span className="omnimux-pibrowse-kv-k">{t('diagExitIp')}</span>
                <span className="omnimux-pibrowse-kv-v omnimux-pibrowse-mono">{String(diagExitIp)}</span>
              </div>
            )}
          </div>

          {diagSteps.length > 0 ? (
            <div className="omnimux-pibrowse-table-wrap">
              <table className="omnimux-pibrowse-table">
                <thead>
                  <tr>
                    <th>{t('diagStage')}</th>
                    <th>{t('diagResult')}</th>
                    <th>{t('diagDetail')}</th>
                  </tr>
                </thead>
                <tbody>
                  {diagSteps.map((step) => (
                    <tr key={step.name}>
                      <td>{step.name}</td>
                      <td>
                        <Badge variant={step.ok ? 'success' : 'error'}>
                          {step.ok ? t('diagStatusOk') : t('diagStatusFail')}
                        </Badge>
                      </td>
                      <td className="omnimux-pibrowse-mono">{step.detail || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="omnimux-pibrowse-muted">{t('diagNoSteps')}</div>
          )}

          <details className="omnimux-pibrowse-details">
            <summary>{t('rawDiagnostics')}</summary>
            <pre className="omnimux-pibrowse-log">
              {JSON.stringify(diagModal?.result ?? {}, null, 2)}
            </pre>
          </details>
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(deleteProxyTarget)}
        onClose={() => setDeleteProxyTarget(null)}
        title={t('deleteProxyTitle')}
        message={`${t('deleteProxyMsgPrefix')}${deleteProxyTarget?.name || deleteProxyTarget?.id || ''}${t('deleteProxyMsgSuffix')}`}
        confirmLabel={t('deleteProxy')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === `del:${deleteProxyTarget?.id}`}
        onConfirm={async () => {
          const target = deleteProxyTarget
          if (!target) return
          setBusyId(`del:${target.id}`)
          try {
            await api.deleteProxy({ proxyId: target.id, confirm: true })
            setDeleteProxyTarget(null)
            await Promise.all([loadData(), onOverviewChanged()])
          } catch (err) {
            onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          } finally {
            setBusyId(null)
          }
        }}
      />

      <ConfirmModal
        open={deleteBlOpen}
        onClose={() => setDeleteBlOpen(false)}
        title={t('deleteRulesetTitle')}
        message={`${t('deleteRulesetMsgPrefix')}${activeBlocklist}${t('deleteRulesetMsgSuffix')}`}
        confirmLabel={t('deleteBlocklist')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        confirmLoading={busyId === 'del-bl'}
        onConfirm={async () => {
          setBusyId('del-bl')
          try {
            await api.manageBlocklists({ action: 'delete', name: activeBlocklist, confirm: true })
            setActiveBlocklist('')
            setBlocklistContent('')
            setSavedBlocklistContent('')
            setDeleteBlOpen(false)
            await loadData()
          } catch (err) {
            onNotify(err instanceof Error ? err.message : t('errorOperation'), true)
          } finally {
            setBusyId(null)
          }
        }}
      />

      <ConfirmModal
        open={Boolean(pendingDiscardAction)}
        onClose={() => setPendingDiscardAction(null)}
        title={t('discardRulesTitle')}
        message={t('discardRulesMsg')}
        confirmLabel={t('discardAndContinue')}
        cancelLabel={t('cancel')}
        confirmVariant="danger"
        onConfirm={async () => {
          const pending = pendingDiscardAction
          setPendingDiscardAction(null)
          if (pending?.type === 'select') {
            await commitSelectBlocklist(pending.name)
          } else if (pending?.type === 'new') {
            setNewBlOpen(true)
          }
        }}
      />
    </>
  )
}
