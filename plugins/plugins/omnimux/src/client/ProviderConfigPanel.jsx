import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DropdownSelect, InputField } from 'dsh-ui-kit'
import { MEDIA_SCENARIOS } from '../settings/runtime-mode.js'

const PROVIDER_LABELS = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  fal: 'fal.ai',
  siliconflow: 'SiliconFlow',
}
function formatProviderOptionLabel(id, t) {
  if (id === 'custom') return t('runtime.providerCustom')
  return PROVIDER_LABELS[id] || id
}
async function request(path, init, fallbackError) {
  const response = await fetch(path, init)
  const value = await response.json()
  if (!response.ok) throw new Error(value?.error || fallbackError)
  if (!value || typeof value !== 'object') throw new Error(fallbackError)
  return value
}

/** A check describes one draft; it never saves or chooses an execution service.
 * `bindScenarios` (first-run guide) names the scenarios to bind to this
 * provider on save — the server merges them into `scenarioBindings`.
 * `onVerified` fires after a confirmed save so a caller can close its guide.
 */
export function ProviderConfigPanel({ t, value, busy, setBusy, setError, setNotice, bindScenarios, onVerified }) {
  const [provider, setProvider] = useState('custom')
  const [endpoint, setEndpoint] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [models, setModels] = useState({})
  const [confirmed, setConfirmed] = useState(null)
  const confirmedRef = useRef(null)
  const providerRef = useRef(provider)
  providerRef.current = provider
  const initialized = useRef(false)
  const reads = useRef(0)
  const credentialEvents = useRef(new Map())
  const [checked, setChecked] = useState(null)
  const generation = useRef(0)
  const [draftVersion, setDraftVersion] = useState(0)
  const [activeAction, setActiveAction] = useState('')
  const actionRef = useRef(false)
  const alive = useRef(true)
  const savedVersion = JSON.stringify([value?.byokProviders || [], value?.scenarioBindings || {}])
  const [hasChecked, setHasChecked] = useState(false)
  useEffect(() => {
    generation.current += 1
    setDraftVersion(generation.current)
    setChecked(null)
  }, [savedVersion])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; generation.current += 1 }
  }, [])
  const editDraft = (apply) => {
    initialized.current = true
    generation.current += 1
    setDraftVersion(generation.current)
    setChecked(null)
    setNotice('')
    apply()
  }
  const reload = useCallback(async () => {
    const readId = ++reads.current
    let next
    try {
      next = await request('/omnimux/byok/config', undefined, t('runtime.responseUnconfirmed'))
      if (!Number.isSafeInteger(next.revision)) throw new Error(t('runtime.responseUnconfirmed'))
    } catch (error) {
      if (!alive.current || readId !== reads.current) return confirmedRef.current
      throw error
    }
    if (!alive.current || readId !== reads.current) return confirmedRef.current || next
    if (alive.current) {
      const previous = confirmedRef.current
      const currentProvider = next.providers?.find((item) => item.provider === providerRef.current)
      const previousProvider = previous?.providers?.find((item) => item.provider === providerRef.current)
      if (previous && (next.revision < previous.revision
        || (next.revision === previous.revision && (currentProvider?.credentialVersion || 0) < (previousProvider?.credentialVersion || 0))
        || (currentProvider?.credentialVersion || 0) < (credentialEvents.current.get(providerRef.current) || 0))) return previous
      const identity = (snapshot) => JSON.stringify([snapshot?.revision, snapshot?.providers?.map((item) => [item.provider, item.revision, item.credentialVersion])])
      if (previous && identity(previous) !== identity(next)) {
        generation.current += 1
        setDraftVersion(generation.current)
        setChecked(null)
        setNotice('')
      }
      confirmedRef.current = next
      setConfirmed(next)
      if (!initialized.current) {
        const saved = next.providers?.find((item) => item.provider === providerRef.current)
        if (saved) { setEndpoint(saved.endpoint || ''); setModels(saved.models || {}) }
        initialized.current = true
      }
    }
    return next
  }, [t, setNotice])
  useEffect(() => {
    let active = true
    void reload().catch((caught) => { if (active) setError(caught.message) })
    return () => { active = false }
  }, [reload, setError])
  useEffect(() => {
    if (!initialized.current) return
    void reload().catch((caught) => { if (alive.current) setError(caught.message) })
  }, [savedVersion, reload, setError])
  useEffect(() => {
    const invalidate = (event) => {
      if (event?.payload?.provider && event.payload.provider !== providerRef.current) return
      const saved = confirmedRef.current?.providers?.find((item) => item.provider === providerRef.current)
      if (event?.payload?.provider && (saved?.credentialVersion || 0) >= event.payload.credentialVersion) return
      if (event?.payload?.provider) credentialEvents.current.set(event.payload.provider, event.payload.credentialVersion)
      generation.current += 1
      setDraftVersion(generation.current)
      setChecked(null)
      setNotice('')
      void reload().catch((caught) => { if (alive.current) setError(caught.message) })
    }
    const stop = window.__omnimuxHubEvents?.subscribe?.('omnimux:provider-config:credential-changed', invalidate)
    const refresh = () => invalidate()
    window.addEventListener('focus', refresh)
    return () => { stop?.(); window.removeEventListener('focus', refresh) }
  }, [reload, setError, setNotice])
  const PROVIDER_DEFAULT_ENDPOINTS = {
    openai: 'https://api.openai.com/v1',
    openrouter: 'https://openrouter.ai/api/v1',
    fal: 'https://fal.run',
    siliconflow: 'https://api.siliconflow.cn/v1',
  }
  const selectProvider = (next) => editDraft(() => {
    const saved = confirmed?.providers?.find((item) => item.provider === next)
    setProvider(next)
    setEndpoint(saved?.endpoint || PROVIDER_DEFAULT_ENDPOINTS[next] || '')
    setModels(saved?.models || {})
    setApiKey('')
    setShowKey(false)
  })
  const payload = (saveIntent = false) => {
    const selected = Object.fromEntries(Object.entries(models)
      .filter(([, model]) => typeof model === 'string' && model.trim())
      .map(([scenario, model]) => [scenario, model.trim()]))
    const body = { provider, endpoint, apiKey: apiKey.trim(), models: selected,
      capabilities: Object.keys(selected), expectedRevision: confirmed?.revision }
    // First-run guide: bind the declared scenarios to this provider on save.
    // The server rejects a scenario the saved provider has no model/capability
    // for, and merges the binding into `scenarioBindings` atomically.
    if (saveIntent && Array.isArray(bindScenarios) && bindScenarios.length) {
      body.scenarioBindings = Object.fromEntries(bindScenarios
        .filter((scenario) => typeof scenario === 'string' && scenario.trim() && selected[scenario])
        .map((scenario) => [scenario, { channel: 'byok', provider }]))
    }
    return body
  }
  const save = async () => {
    if (actionRef.current || busy || !confirmed) return
    actionRef.current = true
    setActiveAction('save')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const value = await request('/omnimux/byok/config', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload(true)),
      }, t('runtime.responseUnconfirmed'))
      if (value.saved !== true || !Number.isSafeInteger(value.revision)) throw new Error(t('runtime.responseUnconfirmed'))
      // Fire the verified callback before the readback: the saved binding can
      // make the first-run guide hide itself and unmount this panel mid-save,
      // which would drop a callback waited on by the closing flow.
      if (typeof onVerified === 'function') onVerified(provider)
      if (!alive.current) return
      const selectedProvider = provider
      reads.current += 1
      const latest = await request('/omnimux/byok/config', undefined, t('runtime.responseUnconfirmed'))
      const savedCredential = value.providers?.find((item) => item.provider === provider)
      const currentCredential = latest.providers?.find((item) => item.provider === provider)
      const observed = confirmedRef.current
      const observedProvider = observed?.providers?.find((item) => item.provider === selectedProvider)
      if (!alive.current || providerRef.current !== selectedProvider || latest.revision !== value.revision
        || currentCredential?.revision !== savedCredential?.revision
        || currentCredential?.credentialVersion !== savedCredential?.credentialVersion
        || (credentialEvents.current.get(selectedProvider) || 0) > currentCredential?.credentialVersion
        || (observed?.revision > latest.revision)
        || (observed?.revision === latest.revision && observedProvider?.credentialVersion !== currentCredential?.credentialVersion)) {
        if (alive.current) await reload()
        return
      }
      reads.current += 1
      confirmedRef.current = latest
      setConfirmed(latest)
      setApiKey('')
      setChecked(null)
      setError('')
      setNotice(t('runtime.savedNotTested'))
    } catch (caught) {
      if (!alive.current) return
      setError(caught instanceof Error ? caught.message : t('runtime.error'))
      try { await reload() } catch (readError) { if (alive.current) setError(readError.message) }
    } finally {
      actionRef.current = false
      if (alive.current) {
        setActiveAction('')
        setBusy(false)
      }
    }
  }
  const check = async () => {
    if (actionRef.current || busy || !confirmed) return
    actionRef.current = true
    setHasChecked(true)
    const version = generation.current
    setActiveAction('check')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const value = await request('/omnimux/byok/test', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload()),
      }, t('runtime.responseUnconfirmed'))
      if (!alive.current) return
      if (version !== generation.current) { setNotice(t('runtime.needsConfirmation')); return }
      if (value.ok !== true || value.checkType !== 'offline-config' || value.persisted !== false) throw new Error(t('runtime.responseUnconfirmed'))
      const snapshot = await reload()
      const currentCredential = snapshot.providers?.find((item) => item.provider === provider)?.credentialVersion || 0
      if (!alive.current) return
      if (version !== generation.current || snapshot.revision !== value.revision || currentCredential !== value.credentialVersion) {
        setNotice(t('runtime.needsConfirmation'))
        return
      }
      setChecked({ version, time: value.checkedAt, credentialVersion: value.credentialVersion })
      setNotice('')
    } catch (caught) {
      if (alive.current && version === generation.current) {
        setError(caught instanceof Error ? caught.message : t('runtime.error'))
        try { await reload() } catch (readError) { if (alive.current) setError(readError.message) }
      }
    } finally {
      actionRef.current = false
      if (alive.current) {
        setActiveAction('')
        setBusy(false)
      }
    }
  }
  const saved = confirmed?.providers?.find((item) => item.provider === provider)
  return (
    <div className="omx-provider-form" data-omnimux-provider-draft="">
      <p className="omnimux-models-card__desc">{t('runtime.serviceHint')}</p>
      <div className="omx-form-row">
        <span className="omx-section-title">{t('runtime.provider')}</span>
        <DropdownSelect id="omnimux-service-provider" aria-label={t('runtime.provider')} value={provider}
          options={['custom', 'openai', 'openrouter', 'fal', 'siliconflow'].map((id) => ({ value: id, label: formatProviderOptionLabel(id, t) }))}
          disabled={busy} onChange={selectProvider} />
      </div>
      <div className="omx-form-row">
        <span className="omx-section-title">{t('runtime.endpoint')}</span>
        <InputField aria-label={t('runtime.endpoint')} value={endpoint} placeholder="https://" disabled={busy}
          onChange={(event) => editDraft(() => setEndpoint(event.target.value))} />
      </div>
      <div className="omx-form-row">
        <span className="omx-section-title">{t('runtime.keyField')}</span>
        <InputField aria-label={t('runtime.keyField')} type={showKey ? 'text' : 'password'} value={apiKey} disabled={busy}
          placeholder={saved?.configured ? t('runtime.keyStored') : t('runtime.keyPlaceholder')}
          suffix={(
            <Button variant="ghost" className="omx-key-reveal" disabled={busy} onClick={() => setShowKey((prev) => !prev)}>
              {showKey ? t('runtime.hideKey') : t('runtime.showKey')}
            </Button>
          )}
          onChange={(event) => editDraft(() => setApiKey(event.target.value))} />
      </div>
      {MEDIA_SCENARIOS.map((scenario) => (
        <div key={scenario} className="omx-form-row">
          <span className="omx-section-title">{t(`runtime.scenario.${scenario}`)}</span>
          <InputField aria-label={`${t(`runtime.scenario.${scenario}`)} ${t('runtime.model')}`} value={models[scenario] || ''}
            placeholder={t('runtime.modelPlaceholder')} disabled={busy}
            onChange={(event) => editDraft(() => setModels((current) => ({ ...current, [scenario]: event.target.value })))} />
        </div>
      ))}
      <p className="omnimux-models-card__desc" role="status">
        {checked?.version === draftVersion ? t('runtime.configChecked') : hasChecked ? t('runtime.notChecked') : ''}
      </p>
      <div className="omx-provider-form-actions">
        <Button variant="ghost" loading={activeAction === 'check' ? true : undefined} disabled={busy || !confirmed} onClick={() => { void check() }}>{t('runtime.checkConfig')}</Button>
        <Button variant="primary" loading={activeAction === 'save' ? true : undefined} disabled={busy || !confirmed} onClick={() => { void save() }}>{t('runtime.save')}</Button>
      </div>
    </div>
  )
}
