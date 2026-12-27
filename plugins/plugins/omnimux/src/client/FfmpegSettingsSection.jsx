import { useEffect, useId, useRef, useState } from 'react'
import { Button, InputField } from 'dsh-ui-kit'
import {
  detectFfmpegPath,
  pickFfmpegFile,
  readFfmpegSettings,
  saveFfmpegSettings,
} from './ffmpeg-settings-api.js'

const EMPTY_DETECTED = Object.freeze({
  missing: true,
  ffmpeg: '',
  ffprobe: '',
  version: null,
  source: 'none',
  configuredPath: '',
  envKey: '',
  installHint: '',
  error: '',
})

function sourceLabel(t, detected) {
  const source = detected?.source
  if (source === 'settings' || source === 'explicit') return t('ffmpeg.sourceCustom')
  if (source === 'env') return detected.envKey ? `${t('ffmpeg.sourceEnv')} (${detected.envKey})` : t('ffmpeg.sourceEnv')
  if (source === 'managed') return t('ffmpeg.sourceManaged')
  if (source === 'path' || source === 'fallback') return t('ffmpeg.sourceAuto')
  return ''
}

function installCommandForPlatform(platform) {
  if (platform === 'win32') return 'winget install Gyan.FFmpeg'
  if (platform === 'darwin') return 'brew install ffmpeg'
  return 'apt install ffmpeg'
}

/**
 * FFmpeg configuration & runtime probe section inside plugin details.
 * Mirrors the verified Settings card layout without global navigation sprawl.
 */
export function FfmpegSettingsSection({ t }) {
  const inputId = useId()
  const [savedPath, setSavedPath] = useState('')
  const [draftPath, setDraftPath] = useState('')
  const [revision, setRevision] = useState(null)
  const [platform, setPlatform] = useState('')
  const [detected, setDetected] = useState(EMPTY_DETECTED)
  const [activeAction, setActiveAction] = useState('')
  const [error, setError] = useState('')
  const opInFlight = useRef(false)
  const mountedRef = useRef(true)
  const busy = activeAction !== ''

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  function applyServerState(payload) {
    const nextPath = typeof payload?.ffmpegPath === 'string' ? payload.ffmpegPath : ''
    setSavedPath(nextPath)
    setDraftPath(nextPath)
    if (Number.isSafeInteger(payload?.revision)) setRevision(payload.revision)
    if (typeof payload?.platform === 'string') setPlatform(payload.platform)
    setDetected(payload?.detected ? { ...EMPTY_DETECTED, ...payload.detected } : EMPTY_DETECTED)
  }

  useEffect(() => {
    let active = true
    readFfmpegSettings()
      .then((value) => {
        if (active) {
          applyServerState(value)
          setError('')
        }
      })
      .catch(() => {
        if (active) setError(t('ffmpeg.readError'))
      })
    return () => { active = false }
  }, [])

  const trimmedDraft = draftPath.trim()
  const trimmedSaved = savedPath.trim()
  const dirty = trimmedDraft !== trimmedSaved
  const loading = revision === null && !error

  async function runDetect(targetPath = trimmedDraft) {
    if (opInFlight.current) return
    opInFlight.current = true
    setActiveAction('detect')
    setError('')
    try {
      if (revision === null) {
        const value = await readFfmpegSettings()
        if (!mountedRef.current) return
        applyServerState(value)
        if (!targetPath) {
          if (value?.detected?.missing) {
            setError(value.detected.error || t('ffmpeg.invalidPath'))
          }
          return
        }
        setDraftPath(targetPath)
      }
      const value = await detectFfmpegPath(targetPath)
      if (!mountedRef.current) return
      if (typeof value?.platform === 'string') setPlatform(value.platform)
      const nextDetected = value?.detected ? { ...EMPTY_DETECTED, ...value.detected } : EMPTY_DETECTED
      setDetected(nextDetected)
      if (nextDetected.missing && targetPath) {
        setError(nextDetected.error || t('ffmpeg.invalidPath'))
      }
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : t('ffmpeg.detectError'))
    } finally {
      opInFlight.current = false
      if (mountedRef.current) setActiveAction('')
    }
  }

  async function save() {
    if (opInFlight.current || revision === null) return
    opInFlight.current = true
    setActiveAction('save')
    setError('')
    try {
      const value = await saveFfmpegSettings({ ffmpegPath: trimmedDraft, expectedRevision: revision })
      if (!mountedRef.current) return
      applyServerState(value)
      if (value?.detected?.missing && trimmedDraft) {
        setError(value.detected.error || t('ffmpeg.invalidPath'))
      }
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : t('ffmpeg.saveError'))
    } finally {
      opInFlight.current = false
      if (mountedRef.current) setActiveAction('')
    }
  }

  async function pick() {
    if (opInFlight.current || busy) return
    opInFlight.current = true
    setActiveAction('pick')
    setError('')
    let pickedPath = null
    try {
      const result = await pickFfmpegFile({ prompt: t('ffmpeg.pickPrompt') })
      if (!mountedRef.current) return
      if (!result?.ok) {
        setError(result?.body?.message || t('ffmpeg.pickError'))
      } else if (typeof result?.body?.path === 'string' && result.body.path.trim()) {
        pickedPath = result.body.path.trim()
        setDraftPath(pickedPath)
      }
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : t('ffmpeg.pickError'))
    } finally {
      opInFlight.current = false
      if (mountedRef.current) setActiveAction('')
    }
    if (pickedPath && mountedRef.current) {
      await runDetect(pickedPath)
    }
  }

  async function resetToAuto() {
    if (opInFlight.current || revision === null) return
    opInFlight.current = true
    setActiveAction('reset')
    setError('')
    try {
      const value = await saveFfmpegSettings({ ffmpegPath: '', expectedRevision: revision })
      if (!mountedRef.current) return
      applyServerState(value)
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : t('ffmpeg.saveError'))
    } finally {
      opInFlight.current = false
      if (mountedRef.current) setActiveAction('')
    }
  }

  const ready = !loading && !detected.missing
  const statusClass = loading
    ? 'omnimux-ffmpeg-status--detecting'
    : ready
      ? 'omnimux-ffmpeg-status--ready'
      : (trimmedDraft && detected.error) || error
        ? 'omnimux-ffmpeg-status--error'
        : 'omnimux-ffmpeg-status--missing'

  const statusText = loading
    ? t('ffmpeg.loading')
    : activeAction === 'detect'
      ? t('ffmpeg.detecting')
      : ready
        ? (detected.source === 'settings' || detected.source === 'explicit' ? t('ffmpeg.statusCustomReady') : t('ffmpeg.statusReady'))
        : (trimmedDraft && detected.error) || error
          ? t('ffmpeg.statusInvalid')
          : t('ffmpeg.statusMissing')

  const srcText = sourceLabel(t, detected)
  const versionText = loading
    ? t('ffmpeg.detectingShort')
    : ready
      ? (detected.version ? `${detected.version}${srcText ? ` (${srcText})` : ''}` : (srcText || t('ffmpeg.versionUnknown')))
      : trimmedDraft
        ? t('ffmpeg.unverified')
        : t('ffmpeg.versionMissing')

  const pathText = loading
    ? t('ffmpeg.detectingShort')
    : detected.ffmpeg || (detected.missing ? t('ffmpeg.pathMissing') : '')

  const inlineError = error || (!loading && detected.missing && trimmedDraft ? (detected.error || t('ffmpeg.invalidPath')) : '')

  return (
    <section className="omnimux-models-card" data-section="ffmpeg-settings" aria-label={t('ffmpeg.title')}>
      <div className="omnimux-models-card__head">
        <h3 className="omnimux-models-card__title">{t('ffmpeg.title')}</h3>
        <p className="omnimux-models-card__desc">{t('ffmpeg.description')}</p>
      </div>
      <div className="omnimux-models-card__body">
        <div className="omnimux-models-card__group-card">
          <div className="omnimux-models-card__row">
            <span className="omnimux-models-card__row-label">{t('ffmpeg.rowStatus')}</span>
            <span className={`omnimux-ffmpeg-row-value ${statusClass}`}>{statusText}</span>
          </div>
          <div className="omnimux-models-card__row">
            <span className="omnimux-models-card__row-label">{t('ffmpeg.rowVersion')}</span>
            <span className="omnimux-ffmpeg-row-value">{versionText}</span>
          </div>
          <div className="omnimux-models-card__row">
            <span className="omnimux-models-card__row-label">{t('ffmpeg.rowPath')}</span>
            <span className="omnimux-ffmpeg-row-value omnimux-ffmpeg-mono">{pathText}</span>
          </div>
        </div>

        <div className="omnimux-ffmpeg-field">
          <label className="omnimux-models-card__row-label" htmlFor={inputId}>
            {t('ffmpeg.inputLabel')}
          </label>
          <div className="omnimux-ffmpeg-input-row">
            <div className="omnimux-ffmpeg-input-main">
              <InputField
                id={inputId}
                aria-label={t('ffmpeg.inputLabel')}
                aria-invalid={inlineError ? 'true' : undefined}
                value={draftPath}
                placeholder={t('ffmpeg.inputPlaceholder')}
                disabled={busy || loading}
                onChange={(event) => {
                  setDraftPath(event.target.value)
                  setError('')
                }}
              />
            </div>
            <Button type="button" variant="outline" disabled={busy || loading} loading={activeAction === 'pick' ? true : undefined} onClick={() => { void pick() }}>
              {t('ffmpeg.pick')}
            </Button>
          </div>
        </div>

        {!loading && revision !== null && Boolean(platform) && detected.missing && !trimmedDraft ? (
          <div className="omnimux-ffmpeg-install" aria-label={t('ffmpeg.installCommand')}>
            {installCommandForPlatform(platform)}
          </div>
        ) : null}

        {(inlineError || !ready) ? (
          <p
            className={`omnimux-ffmpeg-feedback${inlineError ? ' omnimux-ffmpeg-feedback--error' : ''}`}
            role={inlineError ? 'alert' : 'status'}
          >
            {inlineError
              || (trimmedDraft
                ? t('ffmpeg.customHint')
                : t('ffmpeg.missingHint'))}
          </p>
        ) : null}

        <div className="omnimux-ffmpeg-actions">
          <div className="omnimux-ffmpeg-actions__secondary">
            <Button type="button" variant="secondary" disabled={busy || loading} loading={activeAction === 'detect' ? true : undefined} onClick={() => { void runDetect() }}>
              {t(activeAction === 'detect' ? 'ffmpeg.detectingShort' : 'ffmpeg.recheck')}
            </Button>
            <Button type="button" variant="outline" disabled={busy || loading || (!trimmedDraft && !trimmedSaved)} loading={activeAction === 'reset' ? true : undefined} onClick={() => { void resetToAuto() }}>
              {t('ffmpeg.resetAuto')}
            </Button>
          </div>
          <Button type="button" variant="primary" disabled={busy || loading || !dirty} loading={activeAction === 'save' ? true : undefined} onClick={() => { void save() }}>
            {t('ffmpeg.save')}
          </Button>
        </div>
      </div>
    </section>
  )
}
