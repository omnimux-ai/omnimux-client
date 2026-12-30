import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge, Button, ModalDialog, Switch } from 'dsh-ui-kit'
import { getGlobalRewindStore, navigateToRewoundSession } from './store.js'

const PREVIEW_PATH = '/omnimux/session-rewind/preview'
const EXECUTE_PATH = '/omnimux/session-rewind/execute'

function CanvasIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="5" height="5" rx="1" />
      <rect x="9" y="8.5" width="5" height="5" rx="1" />
      <path d="M7 5h3.5A1.5 1.5 0 0 1 12 6.5v2" />
    </svg>
  )
}

function ClipIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M5.5 3v10M10.5 3v10M2 6.5h3.5M10.5 6.5H14M2 9.5h3.5M10.5 9.5H14" />
    </svg>
  )
}

function formatArtifactDetail(item, t) {
  if (item.kind === 'workflow-canvas') {
    const base = t('rewind.canvasVersion', {
      from: String(item.fromVersion ?? '?'),
      to: String(item.toVersion ?? '?'),
    })
    if (typeof item.nodeDelta === 'number' && item.nodeDelta > 0) {
      return `${base}（${t('rewind.nodesRemoved', { count: String(item.nodeDelta) })}）`
    }
    if (typeof item.nodeDelta === 'number' && item.nodeDelta < 0) {
      return `${base}（${t('rewind.nodesRestored', { count: String(Math.abs(item.nodeDelta)) })}）`
    }
    return base
  }
  if (item.kind === 'clip-project') {
    return t('rewind.clipRevision', {
      from: String(item.fromRevision ?? '?'),
      to: String(item.toRevision ?? '?'),
    })
  }
  return ''
}

/**
 * Confirmation modal for session rewind with optional workflow canvas and clip
 * project rollback. Loaded lazily inside `client.pickers.js` only when open.
 */
export function RewindConfirmDialog({
  request,
  t,
  openSession,
  store,
  fetchImpl = globalThis.fetch,
}) {
  const activeStore = store ?? getGlobalRewindStore()
  const [previewState, setPreviewState] = useState({ status: 'loading', data: null, error: null })
  const [restoreArtifacts, setRestoreArtifacts] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState(null)
  const [partialResult, setPartialResult] = useState(null)
  const [retryCount, setRetryCount] = useState(0)
  const generationRef = useRef(0)

  const sessionId = request?.sessionId ?? ''
  const messageId = request?.messageId ?? ''

  const handleClose = useCallback(() => {
    if (submitting) return
    generationRef.current += 1
    activeStore.close()
  }, [activeStore, submitting])

  useEffect(() => {
    if (!sessionId || !messageId) return undefined
    const gen = generationRef.current + 1
    generationRef.current = gen
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    setPreviewState({ status: 'loading', data: null, error: null })
    setSubmitError(null)
    setPartialResult(null)

    const url = `${PREVIEW_PATH}?sessionId=${encodeURIComponent(sessionId)}&messageId=${encodeURIComponent(messageId)}`
    Promise.resolve()
      .then(() => fetchImpl(url, { method: 'GET', ...(controller ? { signal: controller.signal } : {}) }))
      .then(async (res) => {
        const body = await res.json().catch(() => null)
        if (generationRef.current !== gen) return
        if (!res.ok || !body?.ok) {
          setPreviewState({
            status: 'error',
            data: null,
            error: body?.message || t('rewind.previewFailed'),
          })
          return
        }
        setPreviewState({ status: 'ready', data: body, error: null })
        setRestoreArtifacts((body.changedArtifactCount ?? 0) > 0)
      })
      .catch((error) => {
        if (error?.name === 'AbortError' || generationRef.current !== gen) return
        setPreviewState({
          status: 'error',
          data: null,
          error: t('rewind.previewFailed'),
        })
      })

    return () => {
      controller?.abort?.()
    }
  }, [sessionId, messageId, retryCount, fetchImpl, t])

  const preview = previewState.data
  const changedArtifacts = Array.isArray(preview?.artifacts)
    ? preview.artifacts.filter((item) => item?.available && item?.changed)
    : []
  const canRollbackArtifacts = changedArtifacts.length > 0
  const willRollback = canRollbackArtifacts && restoreArtifacts

  const handleConfirm = useCallback(async () => {
    if (!preview || submitting) return
    const gen = generationRef.current
    setSubmitting(true)
    setSubmitError(null)

    try {
      const res = await fetchImpl(EXECUTE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          messageId,
          restoreArtifacts: willRollback,
          ...(willRollback ? { artifactIds: changedArtifacts.map((item) => item.id) } : {}),
        }),
      })
      const body = await res.json().catch(() => null)
      if (generationRef.current !== gen) return
      if (!res.ok || !body?.ok) {
        setSubmitError(body?.message || t('rewind.executeFailed'))
        setSubmitting(false)
        return
      }
      if (Array.isArray(body.failedArtifacts) && body.failedArtifacts.length > 0) {
        setPartialResult(body)
        setSubmitting(false)
        return
      }
      navigateToRewoundSession({
        childSessionId: body.childSessionId,
        returnedText: body.returnedText,
        inheritedWorkspaceId: body.inheritedWorkspaceId,
        openSession,
      })
      setSubmitting(false)
      activeStore.close()
    } catch {
      if (generationRef.current !== gen) return
      setSubmitError(t('rewind.executeFailed'))
      setSubmitting(false)
    }
  }, [preview, submitting, fetchImpl, sessionId, messageId, willRollback, changedArtifacts, openSession, activeStore, t])

  const handleContinueAfterPartial = useCallback(() => {
    if (!partialResult) return
    navigateToRewoundSession({
      childSessionId: partialResult.childSessionId,
      returnedText: partialResult.returnedText,
      inheritedWorkspaceId: partialResult.inheritedWorkspaceId,
      openSession,
    })
    activeStore.close()
  }, [partialResult, openSession, activeStore])

  const primaryLabel = partialResult
    ? t('rewind.openNewSession')
    : (willRollback ? t('rewind.confirmWithArtifacts') : t('rewind.confirmChatOnly'))

  const rollbackHint = !preview
    ? ''
    : canRollbackArtifacts
      ? t('rewind.rollbackHintAvailable')
      : preview.hasCheckpoint
        ? t('rewind.rollbackHintUnchanged')
        : t('rewind.rollbackHintMissing')

  const descriptionText = preview?.mode === 'fresh-start'
    ? t('rewind.descFreshStart')
    : t('rewind.descFork', { count: String(preview?.discardedMessageCount ?? 0) })

  return (
    <ModalDialog
      open={Boolean(request)}
      onClose={handleClose}
      title={t('rewind.title')}
      size="sm"
      closeLabel={t('rewind.cancel')}
      className="omx-rewind-modal"
      footer={(
        <div className="omx-rewind-footer">
          <Button variant="outline" onClick={handleClose} disabled={submitting}>
            {t('rewind.cancel')}
          </Button>
          {partialResult ? (
            <Button variant="primary" data-omx-rewind-continue="" onClick={handleContinueAfterPartial}>
              {primaryLabel}
            </Button>
          ) : (
            <Button
              variant="primary"
              data-omx-rewind-confirm=""
              disabled={previewState.status !== 'ready' || submitting}
              loading={submitting}
              onClick={handleConfirm}
            >
              {primaryLabel}
            </Button>
          )}
        </div>
      )}
    >
      <div className="omx-rewind-body" data-omx-rewind-dialog="">
        {previewState.status === 'loading' && (
          <div className="omx-rewind-status">{t('rewind.loading')}</div>
        )}

        {previewState.status === 'error' && (
          <div className="omx-rewind-error" role="alert">
            <span>{previewState.error}</span>
            <Button variant="outline" size="sm" onClick={() => setRetryCount((n) => n + 1)}>
              {t('rewind.retry')}
            </Button>
          </div>
        )}

        {preview && (
          <>
            <p className="omx-rewind-desc">{descriptionText}</p>

            {preview.messagePreview ? (
              <div className="omx-rewind-quote">
                <div className="omx-rewind-quote-text">{preview.messagePreview}</div>
                {preview.attachmentCount > 0 && (
                  <div className="omx-rewind-quote-meta">
                    {t('rewind.attachmentsKept', { count: String(preview.attachmentCount) })}
                  </div>
                )}
              </div>
            ) : null}

            {preview.isRunning && (
              <div className="omx-rewind-warn" role="status">
                {t('rewind.runningWarning')}
              </div>
            )}

            <div className="omx-rewind-card">
              <div className="omx-rewind-switch-row">
                <div className="omx-rewind-switch-copy">
                  <div className="omx-rewind-switch-title">{t('rewind.rollbackToggleTitle')}</div>
                  <div className="omx-rewind-switch-sub">{rollbackHint}</div>
                </div>
                <Switch
                  size="sm"
                  data-omx-rewind-switch=""
                  checked={willRollback}
                  disabled={!canRollbackArtifacts || submitting || Boolean(partialResult)}
                  aria-label={t('rewind.rollbackToggleTitle')}
                  onChange={setRestoreArtifacts}
                />
              </div>

              {canRollbackArtifacts && (
                <div className="omx-rewind-artifacts">
                  {changedArtifacts.map((item) => (
                    <div key={`${item.kind}:${item.id}`} className="omx-rewind-artifact-item">
                      <div className="omx-rewind-artifact-head">
                        <span className="omx-rewind-artifact-title">
                          {item.kind === 'workflow-canvas' ? <CanvasIcon /> : <ClipIcon />}
                          <span>{item.title}</span>
                        </span>
                        <Badge size="sm" variant="neutral">
                          {item.kind === 'workflow-canvas' ? t('rewind.kindCanvas') : t('rewind.kindClip')}
                        </Badge>
                      </div>
                      <div className="omx-rewind-artifact-detail">
                        {formatArtifactDetail(item, t)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {submitError && (
              <div className="omx-rewind-error" role="alert">
                <span>{submitError}</span>
              </div>
            )}

            {partialResult && (
              <div className="omx-rewind-warn" role="alert" data-omx-rewind-partial="">
                <div>{t('rewind.partialFailure')}</div>
                <ul className="omx-rewind-failed-list">
                  {partialResult.failedArtifacts.map((item) => (
                    <li key={`${item.kind}:${item.id}`}>
                      {item.title || item.id}: {item.reason || t('rewind.executeFailed')}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </ModalDialog>
  )
}
