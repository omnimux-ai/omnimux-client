import { useEffect, useRef, useState } from 'react'
import { Button } from 'dsh-ui-kit'
import { providerById } from '../text-key-providers.js'

async function requestJson(path, init, fetcher) {
  const response = await fetcher(path, init)
  const value = await response.json()
  if (!response.ok) {
    throw new Error(value?.error || '配置未确认')
  }
  if (!value || typeof value !== 'object') {
    throw new Error('配置响应未确认')
  }
  return value
}

/**
 * In-place BYOK key update form rendered inside `TurnFailureRecoveryCard`.
 * Reuses `GET/PUT /omnimux/byok/config` with `expectedRevision` concurrency
 * protection and immediately clears plaintext key state after confirmation.
 */
export function InlineByokKeyForm({
  provider,
  model,
  t,
  onSaved,
  onCancel,
  fetcher = globalThis.fetch,
}) {
  const preset = providerById(provider)
  const effectiveProvider = typeof provider === 'string' && provider.trim()
    ? provider.trim().toLowerCase()
    : preset.id
  const [endpoint, setEndpoint] = useState(preset.endpoint || '')
  const [effectiveModel, setEffectiveModel] = useState(model || preset.models[0] || '')
  const [existingCapabilities, setExistingCapabilities] = useState([])
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [revision, setRevision] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const savingRef = useRef(false)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    let active = true
    const nextPreset = providerById(effectiveProvider)
    setEndpoint(nextPreset.endpoint || '')
    setEffectiveModel(model || nextPreset.models[0] || '')
    setExistingCapabilities([])
    setApiKey('')
    setShowKey(false)
    setRevision(null)
    setLoading(true)
    setError('')
    void requestJson('/omnimux/byok/config', undefined, fetcher)
      .then((value) => {
        if (!active || !aliveRef.current) return
        if (Number.isSafeInteger(value.revision)) {
          setRevision(value.revision)
        } else {
          setError(t('runtime.responseUnconfirmed'))
        }
        const providers = Array.isArray(value.providers) ? value.providers : []
        const matched = providers.find((item) => String(item?.provider || '').toLowerCase() === effectiveProvider)
        if (matched?.endpoint) setEndpoint(String(matched.endpoint))
        if (!model && matched?.models?.text) setEffectiveModel(String(matched.models.text))
        if (Array.isArray(matched?.capabilities)) {
          setExistingCapabilities(matched.capabilities.filter((cap) => typeof cap === 'string' && cap.trim()))
        }
      })
      .catch((caught) => {
        if (active && aliveRef.current) {
          setError(caught instanceof Error ? caught.message : t('runtime.error'))
        }
      })
      .finally(() => {
        if (active && aliveRef.current) setLoading(false)
      })
    return () => { active = false }
  }, [effectiveProvider, fetcher, model, t])

  const handleSave = async () => {
    if (savingRef.current || loading) return
    if (!Number.isSafeInteger(revision)) {
      setError(t('runtime.responseUnconfirmed'))
      return
    }
    const cleanEndpoint = endpoint.trim()
    const cleanKey = apiKey.trim()
    const cleanModel = effectiveModel.trim() || preset.models[0] || ''
    if (!cleanEndpoint) {
      setError(t('failureRecovery.byokEndpointRequired'))
      return
    }
    if (!cleanKey) {
      setError(t('failureRecovery.byokKeyRequired'))
      return
    }
    if (!cleanModel) {
      setError(t('runtime.keyRequired'))
      return
    }

    savingRef.current = true
    setSaving(true)
    setError('')
    try {
      const value = await requestJson('/omnimux/byok/config', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          provider: effectiveProvider,
          endpoint: cleanEndpoint,
          apiKey: cleanKey,
          models: { text: cleanModel },
          capabilities: Array.from(new Set([...existingCapabilities, 'text'])),
          expectedRevision: revision,
        }),
      }, fetcher)
      if (value.saved !== true || !Number.isSafeInteger(value.revision)) {
        throw new Error(t('runtime.responseUnconfirmed'))
      }
      // Clear plaintext key state before invoking continuation callbacks.
      setApiKey('')
      setShowKey(false)
      setRevision(value.revision)
      if (typeof onSaved === 'function') onSaved(effectiveProvider)
    } catch (caught) {
      if (aliveRef.current) {
        setError(caught instanceof Error ? caught.message : t('runtime.error'))
      }
    } finally {
      savingRef.current = false
      if (aliveRef.current) setSaving(false)
    }
  }

  const handleCancel = () => {
    setApiKey('')
    setShowKey(false)
    setError('')
    if (typeof onCancel === 'function') onCancel()
  }

  return (
    <div className="omx-fr-byok-form" data-omx-fr-byok-form="">
      <div className="omx-fr-byok-meta">
        <span>
          {t('failureRecovery.byokProviderLabel')}
          {' '}
          <code>{effectiveProvider}</code>
        </span>
        {effectiveModel ? (
          <span>
            {t('failureRecovery.byokModelLabel')}
            {' '}
            <code>{effectiveModel}</code>
          </span>
        ) : null}
      </div>

      <div className="omx-fr-byok-field">
        <label className="omx-fr-byok-label" htmlFor="omx-fr-byok-endpoint">
          {t('failureRecovery.byokEndpoint')}
        </label>
        <input
          id="omx-fr-byok-endpoint"
          type="url"
          className="omx-fr-byok-input"
          value={endpoint}
          disabled={saving}
          onChange={(event) => {
            setEndpoint(event.target.value)
            if (error) setError('')
          }}
        />
      </div>

      <div className="omx-fr-byok-field">
        <label className="omx-fr-byok-label" htmlFor="omx-fr-byok-key">
          {t('failureRecovery.byokKey')}
        </label>
        <div className="omx-fr-byok-input-wrap">
          <input
            id="omx-fr-byok-key"
            type={showKey ? 'text' : 'password'}
            className="omx-fr-byok-input"
            autoComplete="off"
            placeholder={t('failureRecovery.byokKeyPlaceholder')}
            value={apiKey}
            disabled={saving}
            onChange={(event) => {
              setApiKey(event.target.value)
              if (error) setError('')
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => setShowKey((prev) => !prev)}
          >
            {showKey ? t('failureRecovery.byokHideKey') : t('failureRecovery.byokShowKey')}
          </Button>
        </div>
      </div>

      {error ? (
        <p className="omx-fr-byok-error" role="alert">{error}</p>
      ) : null}

      <div className="omx-fr-byok-actions">
        <Button
          variant="primary"
          size="sm"
          disabled={loading || saving}
          onClick={() => { void handleSave() }}
        >
          {saving ? t('failureRecovery.byokSaving') : t('failureRecovery.byokSaveRetry')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={saving}
          onClick={handleCancel}
        >
          {t('failureRecovery.cancel')}
        </Button>
      </div>
    </div>
  )
}
