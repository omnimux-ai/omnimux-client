import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit'
import { DESKTOP_ONBOARDING_LOGIN_REASON } from './auth-gate.js'
import { useOmnimuxAuth } from './use-omnimux-auth.js'
import { AgentPanel } from './RuntimeModeSection.jsx'
import { TextKeyPanel } from './TextKeyPanel.jsx'
import { hasAnyChannelChoice } from '../settings/runtime-mode.js'
import { injectHubStyles } from './styles.js'

const UNAVAILABLE_SNAPSHOT = Object.freeze({ status: 'unavailable', value: undefined })

/** Read the omnimux settings snapshot without inventing a fresh fallback object. */
function useSettingsSnapshot(scope) {
  return useSyncExternalStore(
    (listener) => {
      if (!scope || typeof scope.subscribe !== 'function') return () => {}
      return scope.subscribe(listener)
    },
    () => (scope && typeof scope.getSnapshot === 'function'
      ? scope.getSnapshot()
      : UNAVAILABLE_SNAPSHOT),
  )
}

/**
 * First-run OmniMux sign-in and alternate model setup on the native onboarding surface.
 */
export function NativeRuntimeSetup({
  t,
  scope,
  renderSurface,
  renderNavigation,
  onRuntimeReady,
}) {
  const snapshot = useSettingsSnapshot(scope)
  const value = snapshot && typeof snapshot.value === 'object' && snapshot.value ? snapshot.value : {}
  const ready = snapshot?.status === 'ready' || (snapshot?.status === undefined && snapshot?.value !== undefined)
  const { state: auth, recheck } = useOmnimuxAuth()
  const [mode, setMode] = useState('official')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [completing, setCompleting] = useState(false)
  const finishing = useRef(false)
  const signInButton = useRef(null)
  const restoreSignInFocus = useRef(false)

  useLayoutEffect(() => {
    if (busy || !restoreSignInFocus.current) return
    restoreSignInFocus.current = false
    // The modal may have closed while this button was still disabled.
    signInButton.current?.focus({ preventScroll: true })
  }, [busy])

  const canAcknowledge = ready || dismissed || completed
  useEffect(() => { injectHubStyles() }, [])
  useEffect(() => {
    if (canAcknowledge) onRuntimeReady?.()
  }, [canAcknowledge, onRuntimeReady])

  const finish = useCallback(async (nextMode) => {
    if (finishing.current) return
    finishing.current = true
    setCompleting(true)
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/omnimux/runtime/mode', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(nextMode === 'official' ? { mode: nextMode, ifUnconfigured: true } : { mode: nextMode }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`)
      }
      setCompleted(true)
    } catch (caught) {
      finishing.current = false
      setCompleting(false)
      setBusy(false)
      setError(caught instanceof Error ? caught.message : t('runtime.error'))
    }
  }, [t])

  const completeOfficial = () => { void finish('official') }

  const loginOfficial = () => {
    if (busy) return
    setError('')
    const gate = typeof window !== 'undefined' ? /** @type {any} */ (window).__omnimuxAuth : undefined
    if (typeof gate?.ensureLogin !== 'function') {
      setError(t('runtime.error'))
      return
    }
    setBusy(true)
    const returnToSignIn = () => {
      restoreSignInFocus.current = true
      setBusy(false)
    }
    const loginFailed = () => { returnToSignIn(); setError(t('runtime.error')) }
    void gate.ensureLogin({
      kind: 'explicit',
      reason: DESKTOP_ONBOARDING_LOGIN_REASON,
      keepOnRetry: true,
      onSuccess: (profile) => {
        if (profile?.logged_in !== true) { loginFailed(); return }
        void recheck()
        completeOfficial()
      },
      onCancel: returnToSignIn,
    }).catch(loginFailed)
  }

  // Agent settings can arrive before the composer connection finishes.
  if (dismissed || completed || (mode !== 'agent' && !busy && !completing && ready && hasAnyChannelChoice(value, snapshot.user))) return null

  const activeBusy = busy || completing
  const official = !ready || mode === 'official'
  const loggedIn = auth.phase === 'ready'
  const select = (next) => {
    setMode(next)
    setError('')
    setNotice('')
  }
  const skip = () => { if (!activeBusy) setDismissed(true) }
  const back = official ? undefined : () => select('official')

  return renderSurface(
    <div className="omnimux-native-runtime-surface">
      <div className="omnimux-native-runtime-page" data-omnimux-native-runtime="">
        <header className="omnimux-native-runtime-header">
          <h1>{t(official ? 'runtime.startTitle' : mode === 'agent' ? 'runtime.agent' : 'runtime.key')}</h1>
          {official && <p>{t(snapshot?.status === 'unavailable' ? 'runtime.settingsUnavailable' : 'runtime.officialHint')}</p>}
        </header>

        {official && <div className="omnimux-native-runtime-actions">
          <div>
            <Button
              ref={signInButton}
              variant="primary"
              className="omnimux-native-runtime-signin"
              disabled={activeBusy || auth.phase === 'checking'}
              onClick={loggedIn ? completeOfficial : loginOfficial}
            >
              {loggedIn ? t('runtime.officialContinueLogged') : t('runtime.officialCta')}
            </Button>
          </div>
          {ready && <div className="omnimux-native-runtime-alternatives" role="group" aria-label={t('runtime.title')}>
            <Button variant="outline" disabled={activeBusy} onClick={() => select('agent')}>{t('runtime.agent')}</Button>
            <Button variant="outline" disabled={activeBusy} onClick={() => select('key')}>{t('runtime.key')}</Button>
          </div>}
        </div>}

        {ready && mode === 'agent' ? (
          <section>
            <AgentPanel
              t={t}
              scope={scope}
              value={value}
              busy={activeBusy}
              setBusy={setBusy}
              error={error}
              setError={setError}
              notice={notice}
              setNotice={setNotice}
              active={true}
              showEmptyState={true}
              showInstallSummary={false}
              onVerified={() => { void finish('agent') }}
            />
          </section>
        ) : null}

        {ready && mode === 'key' ? (
          <section>
            <TextKeyPanel
              t={t}
              busy={activeBusy}
              setBusy={setBusy}
              setError={setError}
              notice={notice}
              setNotice={setNotice}
              bindScenarios={['text']}
              onVerified={() => { void finish('key') }}
            />
          </section>
        ) : null}

        {error ? <p className="omnimux-native-runtime-error" role="alert">{error}</p> : null}

        {typeof renderNavigation === 'function'
          ? renderNavigation({ busy: activeBusy, onBack: back, onSkip: skip })
          : (
            <footer className="omnimux-native-runtime-footer">
              {back && <Button variant="ghost" disabled={activeBusy} onClick={back}>{t('runtime.back')}</Button>}
              <Button
                variant="ghost"
                className="omnimux-native-runtime-skip"
                disabled={activeBusy}
                onClick={skip}
              >
                {t('runtime.skip')}
              </Button>
            </footer>
          )}
      </div>
    </div>,
  )
}
