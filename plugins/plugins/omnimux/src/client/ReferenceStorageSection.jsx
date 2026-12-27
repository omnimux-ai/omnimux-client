import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, InputField } from 'dsh-ui-kit'
import { readStorageSettings, saveStorageSettings } from './reference-storage-api.js'

const EMPTY = { enabled: false, endpoint: '', bucket: '', region: 'auto', publicBaseUrl: '' }
const FIELDS = [
  ['endpoint', 'referenceStorage.endpoint', 'https://…'],
  ['bucket', 'referenceStorage.bucket', 'reference-media'],
  ['region', 'referenceStorage.region', 'auto'],
  ['publicBaseUrl', 'referenceStorage.publicBaseUrl', 'https://media.example.com'],
]
/** The existing settings seat owns placement; this section never reads credential values back. */
export function ReferenceStorageSection({ t }) {
  const [config, setConfig] = useState(EMPTY)
  const [savedEnabled, setSavedEnabled] = useState(false)
  const [revision, setRevision] = useState(null)
  const [hasCredentials, setHasCredentials] = useState(false)
  const [credentialsWritable, setCredentialsWritable] = useState(false)
  const [accessKeyId, setAccessKeyId] = useState('')
  const [secretAccessKey, setSecretAccessKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const saving = useRef(false)
  const loadingRef = useRef(false)
  const mountedRef = useRef(true)
  const tRef = useRef(t)
  tRef.current = t
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  function apply(value) {
    setConfig(value.config)
    setSavedEnabled(value?.config?.enabled === true)
    setRevision(value.revision)
    setHasCredentials(value.hasCredentials === true)
    setCredentialsWritable(value.credentialsWritable === true)
  }
  const loadSettings = useCallback(async () => {
    if (loadingRef.current) return
    loadingRef.current = true
    setError('')
    try {
      const value = await readStorageSettings()
      if (mountedRef.current) apply(value)
    } catch {
      if (mountedRef.current) setError(tRef.current('referenceStorage.readError'))
    } finally {
      loadingRef.current = false
    }
  }, [])
  useEffect(() => {
    void loadSettings()
  }, [loadSettings])
  async function save() {
    if (saving.current || revision === null) return
    saving.current = true
    setBusy(true); setError(''); setNotice('')
    try {
      const value = await saveStorageSettings(Object.assign({}, config, { accessKeyId, secretAccessKey, expectedRevision: revision }))
      if (!mountedRef.current) return
      apply(value)
      setAccessKeyId(''); setSecretAccessKey('')
      setNotice(t('referenceStorage.saved'))
    } catch (caught) {
      if (!mountedRef.current) return
      setError(caught instanceof Error ? caught.message : t('referenceStorage.saveError'))
      const isConflict = caught?.status === 409 || /conflict|revision/i.test(String(caught?.code || caught?.message || ''))
      if (isConflict) {
        try {
          const fresh = await readStorageSettings()
          if (mountedRef.current) apply(fresh)
        } catch (reloadErr) {
          console.warn('[omnimux] reference storage reload after 409 failed:', reloadErr instanceof Error ? reloadErr.message : String(reloadErr))
        }
      }
    } finally {
      saving.current = false
      if (mountedRef.current) setBusy(false)
    }
  }
  return <section className="omnimux-models-card" data-section="reference-storage" aria-label={t('referenceStorage.title')}>
    <div className="omnimux-models-card__head">
      <h3 className="omnimux-models-card__title">{t('referenceStorage.title')}</h3>
      <p className="omnimux-models-card__desc">{t('referenceStorage.description')}</p>
    </div>
    <div className="omnimux-models-card__body">
      <div className="omnimux-models-card__row">
        <span className="omnimux-models-card__row-label">{t('referenceStorage.enabled')}</span>
        <Button type="button" variant="outline" role="switch" aria-checked={config.enabled} disabled={busy || revision === null} onClick={() => { setConfig(Object.assign({}, config, { enabled: !config.enabled })); setNotice('') }}>{t(config.enabled ? 'referenceStorage.on' : 'referenceStorage.off')}</Button>
      </div>
      {config.enabled ? (
        <>
          <div className="omnimux-reference-storage-fields">
            {FIELDS.map(([key, label, placeholder]) => <InputField key={key} label={t(label)} aria-label={t(label)} value={config[key] || ''} placeholder={placeholder} disabled={busy || revision === null} onChange={event => { setConfig(Object.assign({}, config, { [key]: event.target.value })); setNotice('') }} />)}
            <InputField label={t('referenceStorage.access')} aria-label={t('referenceStorage.access')} value={accessKeyId} placeholder={t(hasCredentials ? 'referenceStorage.configured' : 'referenceStorage.access')} autoComplete="off" disabled={busy || !credentialsWritable} onChange={event => setAccessKeyId(event.target.value)} />
            <InputField label={t('referenceStorage.secret')} aria-label={t('referenceStorage.secret')} type="password" value={secretAccessKey} placeholder={t(hasCredentials ? 'referenceStorage.configured' : 'referenceStorage.secret')} autoComplete="new-password" disabled={busy || !credentialsWritable} onChange={event => setSecretAccessKey(event.target.value)} />
          </div>
          <p className="omnimux-models-card__desc">{t('referenceStorage.help')}</p>
        </>
      ) : null}
      {revision === null && !error ? <p role="status">{t('referenceStorage.loading')}</p> : null}
      {error ? (
        <div className="omnimux-reference-storage-error-row">
          <p className="omnimux-reference-storage-error" role="alert">{error}</p>
          {revision === null ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => { void loadSettings() }}>{t('auth.gate.retry')}</Button>
          ) : null}
        </div>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      {config.enabled || savedEnabled ? (
        <Button type="button" variant="primary" loading={busy ? true : undefined} disabled={busy || revision === null} onClick={() => { void save() }}>{t(busy ? 'referenceStorage.saving' : 'referenceStorage.save')}</Button>
      ) : null}
    </div>
  </section>
}
