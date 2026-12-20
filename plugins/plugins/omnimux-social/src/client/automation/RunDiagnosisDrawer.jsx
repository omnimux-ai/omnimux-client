import { useState } from 'react'
import { Badge, Button, ConfirmModal, Drawer, EmptyState } from 'dsh-ui-kit'
import { formatDateTime } from '../analytics/format.js'
import { api } from '../api.js'
import { aggregateRunStats, resolveRunStatusBadge, resolveTriggerLabel } from './auto-utils.js'

const MAX_MANUAL_RETRIES = 5

export function RunDiagnosisDrawer({
  run,
  accounts = [],
  devices = [],
  onClose,
  onChanged,
  onOpenDeviceScreen,
  notify,
  t,
}) {
  const [busy, setBusy] = useState(false)
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false)

  if (!run) return null

  const badge = resolveRunStatusBadge(run.status, t)
  const stats = aggregateRunStats(run)
  const retryUsed = Math.max(Number(run.manualRetryCount || 0), Number(run.manualRetriesTriggered || 0))
  const retryExhausted = retryUsed >= MAX_MANUAL_RETRIES
  const isActive = run.status === 'queued' || run.status === 'running'
  const isHumanAuth = run.status === 'needs_human_auth'
  const canRetry = !isActive && run.status !== 'succeeded' && !retryExhausted

  const firstTask = (run.tasks || []).find((item) => item?.status !== 'succeeded') || (run.tasks || [])[0] || null
  const targetAccount = firstTask ? accounts.find((a) => a.id === firstTask.accountId) || null : null
  const targetDevice = firstTask?.deviceId
    ? devices.find((d) => d.id === firstTask.deviceId) || null
    : targetAccount?.deviceId
      ? devices.find((d) => d.id === targetAccount.deviceId) || null
      : null
  const firstErrorCode = firstTask?.errorCode || ''
  const needsScreenTakeover = isHumanAuth || firstErrorCode === '20115' || firstErrorCode === '20133'

  const allLogs = []
  for (const task of run.tasks || []) {
    for (const logItem of task.logs || []) {
      allLogs.push({
        ...logItem,
        taskId: task.id,
        accountId: task.accountId,
      })
    }
  }
  allLogs.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')))

  const runAction = async (fn) => {
    setBusy(true)
    try {
      await fn()
      await onChanged?.()
    } catch (err) {
      notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Drawer
        open={Boolean(run)}
        onClose={onClose}
        title={t('autoDiagTitle')}
        size="md"
        footer={
          <div className="omnimux-social-auto-actions-row">
            {isActive && (
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setCancelConfirmOpen(true)}>
                {t('autoDiagCancelBtn')}
              </Button>
            )}
            {needsScreenTakeover && targetDevice && (
              <Button
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => onOpenDeviceScreen?.({ device: targetDevice, account: targetAccount })}
              >
                {t('autoDiagOpenScreenBtn')}
              </Button>
            )}
            {isHumanAuth && (
              <Button
                variant="secondary"
                size="sm"
                loading={busy}
                disabled={retryExhausted}
                onClick={() => void runAction(() => api.resumeAutoRunHumanAuth(run.id))}
              >
                {t('autoDiagResumeAuthBtn')}
              </Button>
            )}
            {!isHumanAuth && !isActive && run.status !== 'succeeded' && (
              <Button
                variant="primary"
                size="sm"
                loading={busy}
                disabled={!canRetry}
                title={retryExhausted ? t('autoRunRetryLimitTip') : undefined}
                onClick={() => void runAction(() => api.retryAutoRun(run.id))}
              >
                {t('autoDiagRetryBtn')}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
              {t('close')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-auto-wrap">
          <div className="omnimux-social-auto-telemetry">
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoRunColId')}</span>
              <span className="omnimux-social-auto-telemetry-v">{run.id}</span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoRunColStatus')}</span>
              <Badge variant={badge.variant}>{badge.label}</Badge>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoRunColTrigger')}</span>
              <span className="omnimux-social-auto-telemetry-v">{resolveTriggerLabel(run.trigger, t)}</span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoDiagChannel')}</span>
              <span className="omnimux-social-auto-telemetry-v">
                {targetDevice ? `${targetDevice.name} (${t('autoScriptTagMobile')})` : t('autoScriptTagMobile')}
              </span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoDiagRetryCount')}</span>
              <span className="omnimux-social-auto-telemetry-v">{`${retryUsed} / ${MAX_MANUAL_RETRIES}`}</span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoRunColStats')}</span>
              <span className="omnimux-social-auto-telemetry-v">
                {t('autoStatsSummary')
                  .replace('{w}', String(stats.videosWatched))
                  .replace('{l}', String(stats.likes))
                  .replace('{c}', String(stats.collects))}
              </span>
            </div>
            {firstErrorCode && (
              <div className="omnimux-social-auto-telemetry-row">
                <span className="omnimux-social-auto-telemetry-k">{t('autoDiagErrorCode')}</span>
                <span className="omnimux-social-auto-telemetry-v">{firstErrorCode}</span>
              </div>
            )}
          </div>

          {needsScreenTakeover && (
            <div className="omnimux-social-auto-callout" data-tone="warn" role="status">
              <span>{t('autoDiagHumanAuthHint')}</span>
            </div>
          )}

          {retryExhausted && run.status !== 'succeeded' && (
            <div className="omnimux-social-auto-callout" data-tone="error" role="alert">
              {t('autoDiagRetryCapHint')}
            </div>
          )}

          <div className="omnimux-social-field-group">
            <h3 className="omnimux-social-section-title">{t('autoDiagTasksTitle')}</h3>
            <div className="omnimux-social-auto-log-list">
              {(run.tasks || []).map((task) => {
                const taskBadge = resolveRunStatusBadge(task.status, t)
                const acc = accounts.find((a) => a.id === task.accountId)
                return (
                  <div key={task.id} className="omnimux-social-auto-log-item">
                    <div className="omnimux-social-auto-log-head">
                      <span>{acc?.handle || task.accountId}</span>
                      <Badge variant={taskBadge.variant}>{taskBadge.label}</Badge>
                    </div>
                    {task.errorMessage && <span>{task.errorMessage}</span>}
                  </div>
                )
              })}
            </div>
          </div>

          <div className="omnimux-social-field-group">
            <h3 className="omnimux-social-section-title">{t('autoDiagLogsTitle')}</h3>
            {allLogs.length === 0 ? (
              <EmptyState title={t('autoDiagLogsEmpty')} />
            ) : (
              <div className="omnimux-social-auto-log-list">
                {allLogs.map((entry, idx) => (
                  <div key={`${entry.taskId}-${idx}`} className="omnimux-social-auto-log-item">
                    <div className="omnimux-social-auto-log-head">
                      <span>{entry.stage || entry.level}</span>
                      <span>{formatDateTime(entry.ts)}</span>
                    </div>
                    <span>{entry.message}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Drawer>

      <ConfirmModal
        open={cancelConfirmOpen}
        title={t('autoDiagCancelTitle')}
        message={t('autoDiagCancelDesc')}
        confirmLabel={t('autoDiagCancelBtn')}
        confirmVariant="danger"
        onConfirm={() => {
          setCancelConfirmOpen(false)
          void runAction(() => api.cancelAutoRun(run.id, true))
        }}
        onClose={() => setCancelConfirmOpen(false)}
      />
    </>
  )
}
