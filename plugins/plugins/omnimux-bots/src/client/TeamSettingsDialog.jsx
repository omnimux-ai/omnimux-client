import { useEffect, useId, useState } from 'react'
import { Badge, Button, Divider, EmptyState, ModalDialog } from 'dsh-ui-kit'
import { IconSettingsOutlineRegular, IconShieldOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { errorKey } from './commands.jsx'

function formatArchivedTime(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return new Date(value).toLocaleString()
  }
  if (typeof value === 'string' && value.trim()) return value.trim()
  return ''
}

export function TeamSettingsDialog({
  open = false,
  onClose,
  privateArchives = [],
  botsClient,
  readOnly = false,
  t,
}) {
  const [loadedArchives, setLoadedArchives] = useState(null)
  const [confirmArchive, setConfirmArchive] = useState()
  const [busyId, setBusyId] = useState()
  const [errorCode, setErrorCode] = useState()
  const confirmHeadingId = useId()

  useEffect(() => {
    if (!open) {
      setLoadedArchives(null)
      setConfirmArchive(undefined)
      setBusyId(undefined)
      setErrorCode(undefined)
      return
    }
    if (typeof botsClient?.readPrivateArchives !== 'function') return
    let cancelled = false
    botsClient.readPrivateArchives().then(list => {
      if (!cancelled && Array.isArray(list)) setLoadedArchives(list)
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: private archives fetch skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [open, botsClient])

  const archives = loadedArchives ?? (Array.isArray(privateArchives) ? privateArchives : [])

  async function handleConfirmRelease(entry) {
    if (!entry?.id || readOnly || busyId || typeof botsClient?.releasePrivateArchive !== 'function') return
    setBusyId(entry.id)
    setErrorCode(undefined)
    try {
      await botsClient.releasePrivateArchive(entry.id, { confirmed: true })
      setLoadedArchives(prev => (Array.isArray(prev) ? prev.filter(item => item.id !== entry.id) : null))
      setConfirmArchive(undefined)
    } catch (cause) {
      setErrorCode(cause?.code ?? 'internal')
    } finally {
      setBusyId(undefined)
    }
  }

  const close = () => {
    if (!busyId) onClose?.()
  }

  return <ModalDialog
    open={open}
    size="md"
    title={t('teamSettings')}
    titleIcon={<IconSettingsOutlineRegular size={16} />}
    onClose={close}
    closeLabel={t('close')}
    footer={<div className="omx-bot-form-actions">
      <Button size="sm" variant="primary" disabled={Boolean(busyId)} onClick={close}>{t('close')}</Button>
    </div>}
  >
    <div className="omx-team-settings-body">
      <p className="omx-bot-caption">{t('teamSettingsDesc')}</p>
      {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}

      <Divider />

      <div className="omx-team-section-head">
        <span className="omx-task-section-title">{t('privateArchivesTitle')}</span>
        <Badge size="sm" variant={archives.length > 0 ? 'warning' : 'neutral'}>{archives.length}</Badge>
      </div>

      {errorCode && <p className="omx-task-error" role="alert">{t(errorKey(errorCode))}</p>}

      {confirmArchive && (
        <div className="omx-team-confirm-box" role="region" aria-labelledby={confirmHeadingId}>
          <div className="omx-team-confirm-head">
            <IconShieldOutlineRegular size={15} aria-hidden="true" />
            <strong id={confirmHeadingId}>{t('privateArchiveConfirmTitle', { name: confirmArchive.name })}</strong>
          </div>
          <p className="omx-archive-path">{confirmArchive.workDir || t('privateArchiveNoDir')}</p>
          <p className="omx-bot-placeholder-desc">{t('privateArchiveConfirmDesc')}</p>
          <div className="omx-task-actions">
            <Button
              size="sm"
              variant="outline"
              disabled={Boolean(busyId)}
              onClick={() => setConfirmArchive(undefined)}
            >
              {t('cancel')}
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={busyId === confirmArchive.id}
              disabled={readOnly || Boolean(busyId) || !botsClient?.releasePrivateArchive}
              onClick={() => void handleConfirmRelease(confirmArchive)}
            >
              {t('privateArchiveConfirmBtn')}
            </Button>
          </div>
        </div>
      )}

      {archives.length === 0 ? (
        <EmptyState
          compact
          icon={<IconShieldOutlineRegular size={20} />}
          title={t('privateArchivesEmpty')}
          description={t('privateArchivesEmptyDesc')}
        />
      ) : (
        <div className="omx-archive-list">
          {archives.map(entry => {
            const archivedLabel = formatArchivedTime(entry.archivedAt)
            const isConfirming = confirmArchive?.id === entry.id
            return (
              <div key={entry.id} className="omx-archive-card">
                <div className="omx-archive-head">
                  <div className="omx-archive-title-group">
                    <strong className="omx-task-name">{entry.name}</strong>
                    {entry.archiving && <Badge size="sm" variant="warning">{t('privateArchiveArchiving')}</Badge>}
                  </div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={readOnly || Boolean(busyId) || Boolean(entry.archiving) || isConfirming}
                    onClick={() => {
                      setErrorCode(undefined)
                      setConfirmArchive(entry)
                    }}
                  >
                    {t('privateArchiveRelease')}
                  </Button>
                </div>
                <p className="omx-archive-path">{entry.workDir || t('privateArchiveNoDir')}</p>
                {archivedLabel && <span className="omx-bot-caption">{archivedLabel}</span>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  </ModalDialog>
}
