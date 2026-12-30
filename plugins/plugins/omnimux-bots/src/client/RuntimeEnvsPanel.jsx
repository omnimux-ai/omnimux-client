import { useEffect, useId, useRef, useState } from 'react'
import { Badge, Button, DropdownSelect, EmptyState, IconButton, IconCloseOutline16, InputField } from 'dsh-ui-kit'
import { IconSettingsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { errorKey } from './commands.jsx'

const DEFAULT_PROBE = { id: 'probe-1', label: '', kind: 'binary', target: '', versionArgs: '--version', expectedSubstr: '', pythonPath: 'python3', module: '', path: '', entryType: 'any' }

function statusBadgeVariant(status) {
  if (status === 'ready') return 'success'
  if (status === 'failed') return 'error'
  return 'neutral'
}

function statusLabelKey(status) {
  if (status === 'ready') return 'envProfileStatusReady'
  if (status === 'failed') return 'envProfileStatusFailed'
  return 'envProfileStatusUnchecked'
}

function parseEnvVarsText(raw) {
  const out = {}
  const lines = String(raw ?? '').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) return { error: 'invalid' }
    const key = trimmed.slice(0, eq).trim()
    const val = trimmed.slice(eq + 1)
    out[key] = val
  }
  return { envVars: out }
}

function formatEnvVarsText(map) {
  return Object.entries(map ?? {}).map(([k, v]) => `${k}=${v}`).join('\n')
}

let draftProbeCounter = 0
function nextDraftKey() {
  draftProbeCounter += 1
  return `draft-probe-${draftProbeCounter}`
}

function toDraftProbe(probe, idx) {
  const base = {
    _key: nextDraftKey(),
    id: probe?.id || `probe-${idx + 1}`,
    label: probe?.label || '',
    kind: probe?.kind || 'binary',
    target: probe?.target || '',
    versionArgs: Array.isArray(probe?.versionArgs) ? probe.versionArgs.join(' ') : '--version',
    expectedSubstr: probe?.expectedSubstr || '',
    pythonPath: probe?.pythonPath || 'python3',
    module: probe?.module || '',
    path: probe?.path || '',
    entryType: probe?.entryType || 'any',
  }
  return base
}

function toPayloadProbe(draft, idx) {
  const id = String(draft.id ?? '').trim() || `probe-${idx + 1}`
  const label = String(draft.label ?? '').trim() || id
  if (draft.kind === 'python_module') {
    return {
      id,
      label,
      kind: 'python_module',
      pythonPath: String(draft.pythonPath ?? '').trim() || 'python3',
      module: String(draft.module ?? '').trim(),
    }
  }
  if (draft.kind === 'path_exists') {
    return {
      id,
      label,
      kind: 'path_exists',
      path: String(draft.path ?? '').trim(),
      entryType: draft.entryType === 'file' || draft.entryType === 'dir' ? draft.entryType : 'any',
    }
  }
  const versionArgs = String(draft.versionArgs ?? '').trim()
    ? String(draft.versionArgs).trim().split(/\s+/).slice(0, 6)
    : ['--version']
  const expectedSubstr = String(draft.expectedSubstr ?? '').trim()
  return {
    id,
    label,
    kind: 'binary',
    target: String(draft.target ?? '').trim(),
    versionArgs,
    ...(expectedSubstr ? { expectedSubstr } : {}),
  }
}

export function EnvProbeReadout({ lastCheck, t }) {
  if (!lastCheck || typeof lastCheck !== 'object') {
    return <span className="omx-bot-caption">{t('envProfileStatusUnchecked')}</span>
  }
  const status = lastCheck.status ?? 'unchecked'
  const summary = status === 'ready'
    ? t('envProfileCheckPassed', { passed: lastCheck.passed ?? 0, total: lastCheck.total ?? 0 })
    : (status === 'failed'
        ? t('envProfileCheckFailed', { passed: lastCheck.passed ?? 0, failed: lastCheck.failed ?? 0, total: lastCheck.total ?? 0 })
        : t('envProfileNoProbes'))
  const probes = Array.isArray(lastCheck.probes) ? lastCheck.probes : []
  return <div className="omx-env-check-summary">
    <div className="omx-env-check-head">
      <Badge size="sm" variant={statusBadgeVariant(status)}>{t(statusLabelKey(status))}</Badge>
      <span className="omx-bot-caption">{summary}</span>
    </div>
    {probes.length > 0 && (
      <div className="omx-env-probe-results">
        {probes.map(item => (
          <div key={item.id} className="omx-env-probe-row" data-ok={item.ok ? 'true' : 'false'}>
            <Badge size="sm" variant={item.ok ? 'success' : 'error'}>{item.status}</Badge>
            <span className="omx-env-probe-label">{item.label || item.id}</span>
            <span className="omx-env-probe-msg" title={item.message}>{item.message}</span>
          </div>
        ))}
      </div>
    )}
  </div>
}

export function RuntimeEnvsPanel({ envProfiles = [], botsClient, readOnly = false, t }) {
  const list = Array.isArray(envProfiles) ? envProfiles : []
  const [editing, setEditing] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [busyKey, setBusyKey] = useState(null)
  const [errorCode, setErrorCode] = useState(null)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const confirmHeadingId = useId()
  const pathTextareaId = useId()
  const varsTextareaId = useId()

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const kindOptions = [
    { value: 'binary', label: t('envProfileProbeKindBinary') },
    { value: 'python_module', label: t('envProfileProbeKindPython') },
    { value: 'path_exists', label: t('envProfileProbeKindPath') },
  ]
  const entryTypeOptions = [
    { value: 'any', label: t('envProfileEntryAny') },
    { value: 'file', label: t('envProfileEntryFile') },
    { value: 'dir', label: t('envProfileEntryDir') },
  ]

  function openNew() {
    setErrorCode(null)
    setConfirmDelete(null)
    setEditing({
      isNew: true,
      id: '',
      name: '',
      description: '',
      pathPrependText: '',
      envVarsText: '',
      probes: [{ ...DEFAULT_PROBE, _key: nextDraftKey() }],
    })
  }

  function openEdit(profile) {
    setErrorCode(null)
    setConfirmDelete(null)
    setEditing({
      isNew: false,
      id: profile.id,
      name: profile.name ?? '',
      description: profile.description ?? '',
      pathPrependText: (profile.pathPrepend ?? []).join('\n'),
      envVarsText: formatEnvVarsText(profile.envVars),
      probes: Array.isArray(profile.probes) ? profile.probes.map(toDraftProbe) : [],
    })
  }

  async function runGuarded(key, fn) {
    if (inFlightRef.current || readOnly || !botsClient) return undefined
    inFlightRef.current = true
    setBusyKey(key)
    setErrorCode(null)
    try {
      return await fn()
    } catch (cause) {
      if (mountedRef.current) setErrorCode(cause?.code ?? 'internal')
      return undefined
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setBusyKey(null)
    }
  }

  async function handleSave(event) {
    event.preventDefault()
    if (!editing || typeof botsClient?.saveEnvProfile !== 'function') return
    const parsedVars = parseEnvVarsText(editing.envVarsText)
    if (parsedVars.error) {
      setErrorCode('invalid')
      return
    }
    const pathPrepend = String(editing.pathPrependText ?? '')
      .split(/\r?\n/)
      .map(s => s.trim())
      .filter(Boolean)
    const nextId = editing.id.trim()
    if (editing.isNew && list.some(item => item.id === nextId)) {
      setErrorCode('conflict')
      return
    }
    const payload = {
      id: nextId,
      name: editing.name.trim(),
      description: editing.description.trim(),
      pathPrepend,
      envVars: parsedVars.envVars,
      probes: editing.probes.map(toPayloadProbe),
    }
    const saved = await runGuarded('save', () => botsClient.saveEnvProfile(payload))
    if (saved && mountedRef.current) {
      setEditing(null)
    }
  }

  async function handleCheck(profileId) {
    if (typeof botsClient?.checkEnvProfile !== 'function') return
    await runGuarded(`check:${profileId}`, () => botsClient.checkEnvProfile(profileId))
  }

  async function handleDelete(profileId) {
    if (typeof botsClient?.deleteEnvProfile !== 'function') return
    const removed = await runGuarded(`delete:${profileId}`, () => botsClient.deleteEnvProfile(profileId, { confirm: true }))
    if (removed && mountedRef.current) {
      setConfirmDelete(null)
      if (editing?.id === profileId) setEditing(null)
    }
  }

  return <div className="omx-env-panel">
    <div className="omx-env-panel-head">
      <p className="omx-bot-caption">{t('envProfileNoSecretNote')}</p>
      <Button
        size="xs"
        variant="primary"
        disabled={readOnly || Boolean(busyKey) || !botsClient?.saveEnvProfile}
        onClick={openNew}
      >
        {t('envProfileNew')}
      </Button>
    </div>

    {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}
    {errorCode && <p className="omx-task-error" role="alert">{t(errorKey(errorCode))}</p>}

    {confirmDelete && (
      <div className="omx-team-confirm-box" role="region" aria-labelledby={confirmHeadingId}>
        <strong id={confirmHeadingId}>{t('envProfileDeleteConfirmTitle', { name: confirmDelete.name })}</strong>
        <p className="omx-bot-placeholder-desc">{t('envProfileDeleteConfirmDesc')}</p>
        <div className="omx-task-actions">
          <Button size="xs" variant="outline" disabled={Boolean(busyKey)} onClick={() => setConfirmDelete(null)}>
            {t('cancel')}
          </Button>
          <Button
            size="xs"
            variant="danger"
            loading={busyKey === `delete:${confirmDelete.id}`}
            disabled={readOnly || Boolean(busyKey)}
            onClick={() => void handleDelete(confirmDelete.id)}
          >
            {t('envProfileDeleteConfirmBtn')}
          </Button>
        </div>
      </div>
    )}

    {editing && (
      <form className="omx-env-form" onSubmit={handleSave}>
        <div className="omx-env-form-grid">
          <InputField
            label={t('envProfileId')}
            placeholder={t('envProfileIdPlaceholder')}
            value={editing.id}
            required
            disabled={!editing.isNew || readOnly || Boolean(busyKey)}
            onChange={e => setEditing(prev => ({ ...prev, id: e.target.value }))}
          />
          <InputField
            label={t('envProfileName')}
            placeholder={t('envProfileNamePlaceholder')}
            value={editing.name}
            required
            disabled={readOnly || Boolean(busyKey)}
            onChange={e => setEditing(prev => ({ ...prev, name: e.target.value }))}
          />
        </div>
        <InputField
          label={t('envProfileDesc')}
          value={editing.description}
          disabled={readOnly || Boolean(busyKey)}
          onChange={e => setEditing(prev => ({ ...prev, description: e.target.value }))}
        />
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={pathTextareaId}>{t('envProfilePathPrepend')}</label>
          <textarea
            id={pathTextareaId}
            rows={2}
            placeholder={t('envProfilePathPrependPlaceholder')}
            value={editing.pathPrependText}
            disabled={readOnly || Boolean(busyKey)}
            onChange={e => setEditing(prev => ({ ...prev, pathPrependText: e.target.value }))}
          />
        </div>
        <div className="omx-bot-field">
          <label className="omx-bot-field-label" htmlFor={varsTextareaId}>{t('envProfileEnvVars')}</label>
          <textarea
            id={varsTextareaId}
            rows={2}
            placeholder="KEY=VALUE"
            value={editing.envVarsText}
            disabled={readOnly || Boolean(busyKey)}
            onChange={e => setEditing(prev => ({ ...prev, envVarsText: e.target.value }))}
          />
          <span className="omx-bot-caption">{t('envProfileEnvVarsHint')}</span>
        </div>

        <div className="omx-bot-field">
          <div className="omx-env-panel-head">
            <span className="omx-bot-field-label">{t('envProfileProbes')}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={readOnly || Boolean(busyKey) || editing.probes.length >= 12}
              onClick={() => setEditing(prev => ({
                ...prev,
                probes: [...prev.probes, { ...DEFAULT_PROBE, _key: nextDraftKey(), id: `probe-${prev.probes.length + 1}` }],
              }))}
            >
              {t('envProfileAddProbe')}
            </Button>
          </div>
          <span className="omx-bot-caption">{t('envProfileProbesHint')}</span>
          <div className="omx-env-probe-editor-list">
            {editing.probes.map((probe, idx) => (
              <div key={probe._key ?? `${idx}-${probe.id}`} className="omx-env-probe-editor">
                <div className="omx-env-probe-editor-top">
                  <DropdownSelect
                    aria-label={t('envProfileProbes')}
                    value={probe.kind}
                    options={kindOptions}
                    disabled={readOnly || Boolean(busyKey)}
                    onChange={nextKind => setEditing(prev => ({
                      ...prev,
                      probes: prev.probes.map((item, i) => (i === idx ? { ...item, kind: nextKind } : item)),
                    }))}
                  />
                  <InputField
                    aria-label={t('envProfileProbeIdAria')}
                    placeholder="id"
                    value={probe.id}
                    disabled={readOnly || Boolean(busyKey)}
                    onChange={e => setEditing(prev => ({
                      ...prev,
                      probes: prev.probes.map((item, i) => (i === idx ? { ...item, id: e.target.value } : item)),
                    }))}
                  />
                  <IconButton
                    size="xs"
                    variant="ghost"
                    aria-label={t('envProfileRemoveProbe')}
                    disabled={readOnly || Boolean(busyKey)}
                    onClick={() => setEditing(prev => ({
                      ...prev,
                      probes: prev.probes.filter((_, i) => i !== idx),
                    }))}
                  >
                    <IconCloseOutline16 size={12} />
                  </IconButton>
                </div>
                <div className="omx-env-form-grid">
                  <InputField
                    placeholder={t('envProfileProbeLabelPlaceholder')}
                    value={probe.label}
                    disabled={readOnly || Boolean(busyKey)}
                    onChange={e => setEditing(prev => ({
                      ...prev,
                      probes: prev.probes.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item)),
                    }))}
                  />
                  {probe.kind === 'binary' && (
                    <InputField
                      placeholder={t('envProfileProbeExpectedPlaceholder')}
                      value={probe.expectedSubstr}
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={e => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, expectedSubstr: e.target.value } : item)),
                      }))}
                    />
                  )}
                </div>
                {probe.kind === 'binary' && (
                  <div className="omx-env-form-grid">
                    <InputField
                      placeholder={t('envProfileProbeTargetPlaceholder')}
                      value={probe.target}
                      required
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={e => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, target: e.target.value } : item)),
                      }))}
                    />
                    <InputField
                      placeholder="--version"
                      value={probe.versionArgs}
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={e => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, versionArgs: e.target.value } : item)),
                      }))}
                    />
                  </div>
                )}
                {probe.kind === 'python_module' && (
                  <div className="omx-env-form-grid">
                    <InputField
                      placeholder={t('envProfileProbePythonPlaceholder')}
                      value={probe.pythonPath}
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={e => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, pythonPath: e.target.value } : item)),
                      }))}
                    />
                    <InputField
                      placeholder={t('envProfileProbeModulePlaceholder')}
                      value={probe.module}
                      required
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={e => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, module: e.target.value } : item)),
                      }))}
                    />
                  </div>
                )}
                {probe.kind === 'path_exists' && (
                  <div className="omx-env-form-grid">
                    <InputField
                      placeholder={t('envProfileProbePathPlaceholder')}
                      value={probe.path}
                      required
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={e => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, path: e.target.value } : item)),
                      }))}
                    />
                    <DropdownSelect
                      aria-label={t('envProfileProbeEntryTypeAria')}
                      value={probe.entryType}
                      options={entryTypeOptions}
                      disabled={readOnly || Boolean(busyKey)}
                      onChange={nextType => setEditing(prev => ({
                        ...prev,
                        probes: prev.probes.map((item, i) => (i === idx ? { ...item, entryType: nextType } : item)),
                      }))}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="omx-task-actions">
          <Button type="button" size="xs" variant="outline" disabled={Boolean(busyKey)} onClick={() => setEditing(null)}>
            {t('cancel')}
          </Button>
          <Button type="submit" size="xs" variant="primary" loading={busyKey === 'save'} disabled={readOnly || Boolean(busyKey)}>
            {t('envProfileSave')}
          </Button>
        </div>
      </form>
    )}

    {list.length === 0 && !editing ? (
      <EmptyState
        compact
        icon={<IconSettingsOutlineRegular size={20} />}
        title={t('envProfilesEmpty')}
        description={t('envProfilesEmptyDesc')}
      />
    ) : (
      <div className="omx-env-list">
        {list.map(profile => {
          const checkKey = `check:${profile.id}`
          const status = profile.lastCheck?.status ?? 'unchecked'
          const envKeys = Object.keys(profile.envVars ?? {})
          return (
            <div key={profile.id} className="omx-env-card">
              <div className="omx-env-card-head">
                <div className="omx-env-card-title-group">
                  <strong className="omx-task-name">{profile.name}</strong>
                  <span className="omx-bot-caption">{profile.id}</span>
                  <Badge size="sm" variant={statusBadgeVariant(status)}>{t(statusLabelKey(status))}</Badge>
                </div>
                <div className="omx-task-actions">
                  <Button
                    size="xs"
                    variant="outline"
                    loading={busyKey === checkKey}
                    disabled={readOnly || Boolean(busyKey) || !botsClient?.checkEnvProfile}
                    onClick={() => void handleCheck(profile.id)}
                  >
                    {busyKey === checkKey ? t('envProfileChecking') : t('envProfileCheck')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={readOnly || Boolean(busyKey)}
                    onClick={() => openEdit(profile)}
                  >
                    {t('envProfileEdit')}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={readOnly || Boolean(busyKey)}
                    onClick={() => {
                      setErrorCode(null)
                      setConfirmDelete(profile)
                    }}
                  >
                    {t('envProfileDelete')}
                  </Button>
                </div>
              </div>
              {profile.description && <p className="omx-bot-caption">{profile.description}</p>}
              {(profile.pathPrepend?.length > 0 || envKeys.length > 0) && (
                <div className="omx-env-meta">
                  {profile.pathPrepend?.length > 0 && (
                    <span className="omx-bot-caption">{`PATH+: ${profile.pathPrepend.join(', ')}`}</span>
                  )}
                  {envKeys.length > 0 && (
                    <span className="omx-bot-caption">{`ENV: ${envKeys.join(', ')}`}</span>
                  )}
                </div>
              )}
              <EnvProbeReadout lastCheck={profile.lastCheck} t={t} />
            </div>
          )
        })}
      </div>
    )}
  </div>
}
