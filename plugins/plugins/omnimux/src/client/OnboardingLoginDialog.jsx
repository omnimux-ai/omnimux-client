import { useLayoutEffect, useRef } from 'react'
import { Button, CopyButton, ModalDialog } from 'dsh-ui-kit'
import { LOGIN_GATE_COPY_KEYS as COPY } from './login-gate-view.js'

export function OnboardingLoginDialog({ t, view, failedDetail, onAction, onClose }) {
  const cancelButton = useRef(null)
  const copyButton = useRef(null)
  const waiting = view.phase === 'waiting'
  const deviceCode = waiting && view.userCode !== '—' ? view.userCode : ''
  const showAction = view.showCta || (waiting && view.verificationUrl)
  const actionLabel = waiting ? COPY.reopen : view.showRetry ? COPY.retry : 'runtime.oauthOpenPage'
  const statusLabel = view.phase === 'starting' ? 'runtime.oauthStarting'
    : deviceCode ? 'runtime.oauthWaitingDevice' : 'runtime.oauthWaitingBrowser'

  useLayoutEffect(() => {
    // A phase change can remove the focused authorization or copy control.
    if (document.activeElement === document.body) cancelButton.current?.focus({ preventScroll: true })
  }, [view.phase])

  const restoreCopyFocus = () => {
    // The clipboard fallback briefly focuses an offscreen textarea.
    if (document.activeElement === document.body) copyButton.current?.focus({ preventScroll: true })
  }

  let content
  if (view.showWaiting) {
    content = <div>
      <p className="omnimux-onboarding-login-status" role="status">{t(statusLabel)}</p>
      {deviceCode && <div className="omx-device-code-row">
        <code className="omx-device-code">{deviceCode}</code>
        <CopyButton
          ref={copyButton}
          text={deviceCode}
          label={t('runtime.oauthCopyCode')}
          onCopy={restoreCopyFocus}
          onError={restoreCopyFocus}
        />
      </div>}
    </div>
  } else if (view.showError) {
    content = <p className="omnimux-onboarding-login-status" role="alert">{failedDetail}</p>
  }

  return <ModalDialog
    open
    size="sm"
    className="omnimux-onboarding-login-dialog"
    title={t('auth.gate.title')}
    closeLabel={t(COPY.close)}
    onClose={onClose}
    footer={<div className="omnimux-onboarding-login-actions">
      <Button ref={cancelButton} variant="outline" onClick={onClose}>{t(COPY.cancel)}</Button>
      {showAction && <Button variant="primary" onClick={onAction}>{t(actionLabel)}</Button>}
    </div>}
  >
    {content}
  </ModalDialog>
}
