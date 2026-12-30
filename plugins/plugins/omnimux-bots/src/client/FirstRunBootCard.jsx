import { useEffect, useRef, useState } from 'react'
import { Badge, Button, IconButton, IconCloseOutline16 } from 'dsh-ui-kit/controls'
import { botTemplate, localizeTemplate } from '../templates.js'
import { BotAvatar } from './avatar-art.jsx'
import { errorKey } from './commands.jsx'

function StepIcon({ state }) {
  if (state === 'done') {
    return (
      <span className="omx-first-run-step-mark" data-state="done" aria-hidden="true">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 13l4 4L19 7" />
        </svg>
      </span>
    )
  }
  if (state === 'failed') {
    return (
      <span className="omx-first-run-step-mark" data-state="failed" aria-hidden="true">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
          <path d="M12 7v6" />
          <path d="M12 17h.01" />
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
  lang,
}) {
  const [retryingBotId, setRetryingBotId] = useState(null)
  const [retryErrorState, setRetryErrorState] = useState(null)
  const [hintDismissedFor, setHintDismissedFor] = useState(null)
  const mountedRef = useRef(true)
  const botIdRef = useRef(bot?.id ?? null)
  botIdRef.current = bot?.id ?? null

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  if (!bot || bot.firstRun !== true) return null

  const activeLang = lang ?? (typeof document !== 'undefined' ? document.documentElement?.lang : 'zh')
  const kickoff = bot.firstRunKickoff
  const status = kickoff?.status ?? 'sent'
  const isGenerating = sessionStatus?.running === true
  const hasPreview = Boolean(String(activity?.lastMessagePreview ?? '').trim())
  const showFullBoot = status === 'pending' || status === 'failed' || (status === 'sent' && isGenerating && !hasPreview)

  const retrying = retryingBotId === bot.id
  const retryError = retryErrorState?.botId === bot.id ? retryErrorState.code : undefined

  const tpl = bot.templateId ? localizeTemplate(botTemplate(bot.templateId), activeLang) : undefined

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

  if (!showFullBoot) {
    if (hintDismissedFor === bot.id) return null
    return (
      <div className="omx-first-run-hint" data-omx-first-run-state="active" role="status">
        <span className="omx-first-run-dot" aria-hidden="true" />
        <span className="omx-first-run-hint-text">{t('firstRunActiveHint')}</span>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label={t('firstRunDismissHint')}
          onClick={() => setHintDismissedFor(bot.id)}
        >
          <IconCloseOutline16 size={12} />
        </IconButton>
      </div>
    )
  }

  const isFailed = status === 'failed'
  const steps = [
    { id: 'create', label: t('firstRunStepCreate'), state: 'done' },
    { id: 'session', label: t('firstRunStepSession'), state: 'done' },
    { id: 'kickoff', label: t('firstRunStepKickoff'), state: isFailed ? 'failed' : 'running' },
  ]

  return (
    <div
      className="omx-first-run-card"
      data-omx-first-run-state={isFailed ? 'failed' : 'pending'}
      role="status"
      aria-live="polite"
    >
      <div className="omx-first-run-head">
        <div className="omx-first-run-meta">
          <span className="omx-bot-avatar-tile omx-first-run-avatar" data-color={bot.color || 'green'}>
            <BotAvatar bot={bot} size={18} />
          </span>
          <span className="omx-first-run-title">{t('firstRunBootTitle')}</span>
          {tpl && <Badge size="sm" variant="neutral">{tpl.name}</Badge>}
        </div>
        <Badge size="sm" variant={isFailed ? 'error' : 'brand'}>
          {t(isFailed ? 'firstRunStatusFailed' : 'firstRunStatusPreparing')}
        </Badge>
      </div>

      <ol className="omx-first-run-steps">
        {steps.map(step => (
          <li key={step.id} className="omx-first-run-step" data-state={step.state}>
            <StepIcon state={step.state} />
            <span className="omx-first-run-step-label">{step.label}</span>
          </li>
        ))}
      </ol>

      {isFailed && (
        <div className="omx-first-run-retry-row">
          <span className="omx-first-run-error-text">
            {retryError ? t(errorKey(retryError)) : (kickoff?.error || t('firstRunKickoffFailedDefault'))}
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
      )}
    </div>
  )
}
