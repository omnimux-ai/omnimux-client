import { useState } from 'react'
import { Button } from 'dsh-ui-kit'
import { classifySendError } from './classify.js'

function sendBarMessage(classified, t) {
  if (classified.kind === 'busy') return t('failureRecovery.sendBusy')
  if (classified.kind === 'attachment') {
    return classified.detail
      ? t('failureRecovery.sendAttachmentDetail', { detail: classified.detail })
      : t('failureRecovery.sendAttachment')
  }
  return classified.detail
    ? t('failureRecovery.sendRejectedDetail', { detail: classified.detail })
    : t('failureRecovery.sendRejected')
}

/**
 * Persistent send-failure recovery strip rendered above the composer card via
 * `conversation.input.dock`. Draft content stays untouched in the editor.
 */
export function FailedSendRecoveryBar({
  session,
  input,
  sessionId,
  useSession,
  useInput,
  inputActions,
  t,
  focusComposer,
}) {
  const promptError = typeof useSession === 'function'
    ? (useSession((s) => s.promptError) ?? null)
    : (session?.promptError ?? null)
  const phase = typeof useInput === 'function'
    ? (useInput((s) => s.phase) ?? 'plain')
    : (input?.phase ?? 'plain')

  const [dismissedError, setDismissedError] = useState(null)

  const classified = classifySendError(promptError)
  if (!classified || dismissedError === promptError) return null

  const sending = phase === 'sending' || phase === 'submitting' || phase === 'adjudicating'

  return (
    <div
      className="omx-fr-send-bar"
      data-tone={classified.tone}
      role="alert"
      data-omx-fr-send-bar=""
    >
      <div className="omx-fr-send-bar-msg">
        <span
          className={`omx-fr-dot ${classified.tone === 'warn' ? 'omx-fr-dot--warn' : 'omx-fr-dot--error'}`}
          aria-hidden="true"
        />
        <span>{sendBarMessage(classified, t)}</span>
      </div>
      <div className="omx-fr-send-bar-actions">
        <Button
          variant="primary"
          size="sm"
          className="omx-fr-send-bar-btn omx-fr-send-bar-btn--primary"
          disabled={sending}
          onClick={() => inputActions?.submit?.()}
        >
          {sending ? t('failureRecovery.sending') : t('failureRecovery.sendRetry')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="omx-fr-send-bar-btn"
          onClick={() => focusComposer?.(sessionId)}
        >
          {t('failureRecovery.sendFocusDraft')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          className="omx-fr-send-bar-btn"
          onClick={() => setDismissedError(promptError)}
        >
          {t('failureRecovery.dismiss')}
        </Button>
      </div>
    </div>
  )
}
