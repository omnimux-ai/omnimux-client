import { useEffect, useRef, useState } from 'react'
import { Button } from 'dsh-ui-kit/controls'
import { BotAvatar } from './avatar-art.jsx'
import { errorKey } from './commands.jsx'

/** Determine whether the first-run setup tray should remain visible above the composer. */
export function shouldShowFirstRunBoot(bot, activity, sessionStatus) {
  if (!bot || bot.firstRun !== true) return false
  const status = bot.firstRunKickoff?.status ?? 'sent'
  if (status === 'pending' || status === 'failed') return true
  const isGenerating = sessionStatus?.running === true
  const hasPreview = Boolean(String(activity?.lastMessagePreview ?? '').trim())
  return status === 'sent' && isGenerating && !hasPreview
}

function StepIcon({ state }) {
  if (state === 'done') {
    return (
      <span className="omx-first-run-step-mark" data-state="done" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M8.5 12.2l2.3 2.3 4.7-4.8" />
        </svg>
      </span>
    )
  }
  return <span className="omx-first-run-step-mark omx-first-run-step-spin" data-state="running" aria-hidden="true" />
}

export function FirstRunBootCard({
  bot,
  activity,
  sessionStatus,
  readOnly = false,
  botsClient,
  t,
}) {
  const [retryingBotId, setRetryingBotId] = useState(null)
  const [retryErrorState, setRetryErrorState] = useState(null)
  const mountedRef = useRef(true)
  const botIdRef = useRef(bot?.id ?? null)
  botIdRef.current = bot?.id ?? null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  if (!shouldShowFirstRunBoot(bot, activity, sessionStatus)) return null

  const kickoff = bot.firstRunKickoff
  const isFailed = kickoff?.status === 'failed'
  const retrying = retryingBotId === bot.id
  const retryError = retryErrorState?.botId === bot.id ? retryErrorState.code : undefined

  async function handleRetry() {
    if (retrying || readOnly) return
    const targetBotId = bot.id
    setRetryingBotId(targetBotId)
    setRetryErrorState(prev => (prev?.botId === targetBotId ? null : prev))
    try {
      if (typeof botsClient?.retryKickoff === 'function') {
        await botsClient.retryKickoff(targetBotId)
      } else if (typeof botsClient?.run === 'function') {
        await botsClient.run({ action: 'retryKickoff', botId: targetBotId })
      }
    } catch (cause) {
      if (mountedRef.current && botIdRef.current === targetBotId) {
        setRetryErrorState({ botId: targetBotId, code: cause?.code ?? 'failedAction' })
      }
    } finally {
      if (mountedRef.current) {
        setRetryingBotId(prev => (prev === targetBotId ? null : prev))
      }
    }
  }

  if (isFailed) {
    return (
      <div
        className="omx-first-run-card"
        data-omx-first-run-state="failed"
        role="alert"
      >
        <div className="omx-first-run-body">
          <span className="omx-first-run-avatar">
            <BotAvatar bot={bot} size={44} state="failed" />
          </span>
          <div className="omx-first-run-retry-row">
            <span className="omx-first-run-error-wrap">
              <span className="omx-first-run-step-mark" data-state="failed" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v4.5" />
                  <path d="M12 16h.01" />
                </svg>
              </span>
              <span className="omx-first-run-error-text">
                {retryError ? t(errorKey(retryError)) : (kickoff?.error || t('firstRunKickoffFailedDefault'))}
              </span>
            </span>
            <Button
              size="xs"
              variant="primary"
              disabled={readOnly || retrying}
              loading={retrying}
              onClick={() => void handleRetry()}
            >
              {t('firstRunRetryKickoff')}
            </Button>
          </div>
        </div>
      </div>
    )
  }

  const steps = [
    { id: 'create', label: t('firstRunStepCreate'), state: 'done' },
    { id: 'session', label: t('firstRunStepSession'), state: 'done' },
    { id: 'kickoff', label: t('firstRunStepKickoff'), state: 'running' },
  ]

  return (
    <div
      className="omx-first-run-card"
      data-omx-first-run-state="pending"
      role="status"
      aria-live="polite"
    >
      <div className="omx-first-run-body">
        <span className="omx-first-run-avatar">
          <BotAvatar bot={bot} size={44} state="running" watch />
        </span>
        <ol className="omx-first-run-steps">
          {steps.map(step => (
            <li key={step.id} className="omx-first-run-step" data-state={step.state}>
              <StepIcon state={step.state} />
              <span className="omx-first-run-step-label">{step.label}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
