import { useEffect, useId, useRef, useState } from 'react'
import { Badge, Button, EmptyState, ModalDialog, Tabs } from 'dsh-ui-kit/controls'
import { IconSettingsOutlineRegular, IconShieldOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { errorKey } from './commands.jsx'
import { LocalAgentsPanel } from './LocalAgentsPanel.jsx'
import { MemoryPanel } from './MemoryPanel.jsx'
import { RuntimeEnvsPanel } from './RuntimeEnvsPanel.jsx'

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
  envProfiles = [],
  bots = [],
  prefs,
  botsClient,
  readOnly = false,
  initialTab = 'privacy',
  t,
}) {
  const propList = Array.isArray(privateArchives) ? privateArchives : []
  const propSignature = JSON.stringify(propList.map(item => ({
    id: item?.id ?? '',
    name: item?.name ?? '',
    workDir: item?.workDir ?? '',
    archivedAt: item?.archivedAt ?? null,
    archiving: Boolean(item?.archiving),
  })))

  const [activeTab, setActiveTab] = useState(initialTab)
  const [loadedArchives, setLoadedArchives] = useState(null)
  const [confirmArchive, setConfirmArchive] = useState()
  const [busyId, setBusyId] = useState()
  const [errorCode, setErrorCode] = useState()
  const confirmHeadingId = useId()

  const mountedRef = useRef(true)
  const openRef = useRef(open)
  openRef.current = open
  const latestPropListRef = useRef(propList)
  latestPropListRef.current = propList
  const syncSeqRef = useRef(0)
  const lastOpenRef = useRef(false)
  const lastPropSigRef = useRef(propSignature)
  const inFlightRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!open) {
      syncSeqRef.current += 1
      setLoadedArchives(null)
      setConfirmArchive(undefined)
      setBusyId(undefined)
      setErrorCode(undefined)
      return
    }
    setActiveTab(initialTab || 'privacy')
    if (typeof botsClient?.readPrivateArchives !== 'function') return
    let cancelled = false
    const fetchSeq = ++syncSeqRef.current
    botsClient.readPrivateArchives().then(list => {
      if (!cancelled && syncSeqRef.current === fetchSeq && Array.isArray(list)) {
        setLoadedArchives(list)
      }
    }).catch(err => {
      if (!cancelled) console.debug?.('omnimux-bots: private archives fetch skipped', err?.code ?? err?.message)
    })
    return () => { cancelled = true }
  }, [open, botsClient])

  useEffect(() => {
    if (!open) {
      lastOpenRef.current = false
      lastPropSigRef.current = propSignature
      return
    }
    if (!lastOpenRef.current) {
      lastOpenRef.current = true
      lastPropSigRef.current = propSignature
      return
    }
    if (propSignature === lastPropSigRef.current) return
    lastPropSigRef.current = propSignature
    syncSeqRef.current += 1
    setLoadedArchives(null)
  }, [open, propSignature])

  const archives = loadedArchives ?? propList

  useEffect(() => {
    if (!confirmArchive) return
    const nextMatch = archives.find(item => item.id === confirmArchive.id)
    if (!nextMatch || nextMatch.archiving) {
      setConfirmArchive(undefined)
      return
    }
    if (
      nextMatch.name !== confirmArchive.name
      || nextMatch.workDir !== confirmArchive.workDir
      || nextMatch.archivedAt !== confirmArchive.archivedAt
    ) {
      setConfirmArchive(nextMatch)
    }
  }, [archives, confirmArchive])

  async function handleConfirmRelease(entry) {
    if (
      inFlightRef.current
      || !entry?.id
      || readOnly
      || busyId
      || entry.archiving
      || typeof botsClient?.releasePrivateArchive !== 'function'
    ) {
      return
    }
    inFlightRef.current = true
    syncSeqRef.current += 1
    setBusyId(entry.id)
    setErrorCode(undefined)
    try {
      await botsClient.releasePrivateArchive(entry.id, { confirmed: true })
      if (mountedRef.current && openRef.current) {
        setLoadedArchives(prev => (Array.isArray(prev) ? prev : latestPropListRef.current).filter(item => item.id !== entry.id))
        setConfirmArchive(undefined)
      }
    } catch (cause) {
      if (mountedRef.current && openRef.current) {
        setErrorCode(cause?.code ?? 'internal')
      }
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) {
        setBusyId(undefined)
      }
    }
  }

  const close = () => {
    if (!busyId && !inFlightRef.current) onClose?.()
  }

  const tabItems = [
    { id: 'privacy', label: t('privateArchivesTitle'), badge: archives.length || undefined },
    { id: 'local-agents', label: t('m6CliTitle') },
    ...(botsClient ? [{ id: 'team-memory', label: t('teamMemoryTab') }] : []),
    ...(botsClient ? [{ id: 'runtime-envs', label: t('envProfilesTab'), badge: envProfiles.length || undefined }] : []),
  ]
  const memoryOwnerBot = Array.isArray(bots) ? bots.find(b => b?.id && b.private !== true) : undefined

  return <ModalDialog
    open={open}
    size="lg"
    className="omx-team-settings-dialog"
    contentClassName="omx-team-settings-content"
    title={t('teamSettings')}
    titleIcon={<IconSettingsOutlineRegular size={16} />}
    onClose={close}
    closeLabel={t('close')}
  >
    <div className="omx-team-settings-tabs">
      <Tabs
        size="sm"
        variant="underline"
        items={tabItems}
        activeId={activeTab}
        onChange={setActiveTab}
      />
    </div>

    <div className="omx-team-settings-pane">
      {activeTab === 'privacy' && (
        <>
          {readOnly && <p className="omx-bot-caption">{t('readOnlyWindowHint')}</p>}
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
                  disabled={readOnly || Boolean(busyId) || Boolean(confirmArchive.archiving) || !botsClient?.releasePrivateArchive}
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
        </>
      )}

      {activeTab === 'local-agents' && (
        <LocalAgentsPanel botsClient={botsClient} readOnly={readOnly} t={t} />
      )}

      {activeTab === 'team-memory' && (
        memoryOwnerBot ? (
          <MemoryPanel
            owner={{ botId: memoryOwnerBot.id, name: memoryOwnerBot.name || t('teamMemoryTab') }}
            teamOnly
            botsClient={botsClient}
            readOnly={readOnly}
            prefs={prefs}
            t={t}
          />
        ) : (
          <EmptyState
            compact
            icon={<IconSettingsOutlineRegular size={20} />}
            title={t('teamMemoryTab')}
            description={t('teamMemoryNoBot')}
          />
        )
      )}

      {activeTab === 'runtime-envs' && (
        <RuntimeEnvsPanel
          envProfiles={envProfiles}
          botsClient={botsClient}
          readOnly={readOnly}
          t={t}
        />
      )}
    </div>
  </ModalDialog>
}
