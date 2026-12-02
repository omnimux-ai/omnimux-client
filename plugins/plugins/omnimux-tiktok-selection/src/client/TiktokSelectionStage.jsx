import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge, PageHeader, Tabs } from 'dsh-ui-kit'
import { api } from './api.js'
import { AutomationRiskPanel } from './AutomationRiskPanel.jsx'
import { DiscoveryPanel } from './DiscoveryPanel.jsx'
import { LibraryAssetsPanel } from './LibraryAssetsPanel.jsx'
import { SELECTION_TAB_ID } from './sidebar-entry.js'
import { injectTiktokSelectionStyles } from './styles.js'
import { ThreeGatePanel } from './ThreeGatePanel.jsx'

export function TiktokSelectionStage({ t, stage, store, visible = true }) {
  useEffect(() => {
    injectTiktokSelectionStyles()
  }, [])

  useEffect(() => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!wb || typeof wb.attachStore !== 'function' || !store) return undefined
    wb.attachStore(store)
    return () => {
      wb.detachStore?.(store)
    }
  }, [store])

  const [activeTab, setActiveTab] = useState('discovery')
  const [overview, setOverview] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [libraryToken, setLibraryToken] = useState(0)
  const [toast, setToast] = useState(null)
  const toastTimerRef = useRef(null)
  // Keep-alive: once opened, stay mounted and hide in place instead of
  // unmounting, so panel state (filters, task progress) survives tab switches.
  const [everOpened, setEverOpened] = useState(visible)
  useEffect(() => {
    if (visible) setEverOpened(true)
  }, [visible])

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
  }, [])

  const notify = useCallback((message, isError = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ message, isError })
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      setToast((cur) => (cur?.message === message ? null : cur))
    }, 3200)
  }, [])

  const loadOverview = useCallback(async () => {
    setRefreshing(true)
    try {
      const data = await api.getOverview()
      setOverview(data)
    } catch (err) {
      notify(err?.message || t('initStageError'), true)
    } finally {
      setRefreshing(false)
    }
  }, [notify, t])

  useEffect(() => {
    if (visible) loadOverview()
  }, [visible, loadOverview])

  const bumpLibrary = useCallback(() => {
    setLibraryToken((n) => n + 1)
    loadOverview()
  }, [loadOverview])

  const handleClose = () => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (wb && typeof wb.closeTab === 'function') wb.closeTab(SELECTION_TAB_ID)
    else stage?.set?.(false)
  }

  const tabItems = [
    { id: 'discovery', label: t('tabDiscovery') },
    { id: 'gate', label: t('tabThreeGate'), badge: overview?.stats?.tasksTotal || undefined },
    { id: 'library', label: t('tabLibrary'), badge: overview?.stats?.libraryTotal || undefined },
    { id: 'assets', label: t('tabAssets'), badge: overview?.stats?.assetsReadyCount || undefined },
    { id: 'automation', label: t('tabAutomation'), badge: overview?.stats?.activeSchedulesCount || undefined },
    { id: 'risk', label: t('tabRiskSettings') },
  ]

  return (
    <div
      role="region"
      aria-label={t('title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-ttsel-stage"
      data-visible={visible ? 'true' : 'false'}
      style={everOpened && !visible ? { display: 'none' } : undefined}
    >
      <div className="omnimux-ttsel-stage-body omx-stage-scroll">
        <PageHeader
          title={t('title')}
          badge={
            overview?.capabilities?.hasSocialDataSeam ? (
              <Badge variant="success">{t('hubOnline')}</Badge>
            ) : (
              <Badge variant="neutral">{t('snapshotModeBadge')}</Badge>
            )
          }
          onRefresh={loadOverview}
          refreshing={refreshing}
          refreshTitle={t('refresh')}
          onClose={handleClose}
          closeTitle={t('close')}
        />

        <div className="omnimux-ttsel-tabs-wrap omx-stage-sticky">
          <Tabs items={tabItems} activeId={activeTab} onChange={setActiveTab} />
        </div>

        <div className="omnimux-ttsel-content">
          {activeTab === 'discovery' && (
            <DiscoveryPanel
              overview={overview}
              t={t}
              onNotify={notify}
              onLibraryChanged={bumpLibrary}
              onSnapshotsChanged={loadOverview}
            />
          )}
          {activeTab === 'gate' && (
            <ThreeGatePanel overview={overview} t={t} onNotify={notify} onLibraryChanged={bumpLibrary} />
          )}
          {activeTab === 'library' && (
            <LibraryAssetsPanel
              assetsOnly={false}
              overview={overview}
              t={t}
              onNotify={notify}
              refreshToken={libraryToken}
              onLibraryChanged={bumpLibrary}
            />
          )}
          {activeTab === 'assets' && (
            <LibraryAssetsPanel
              assetsOnly={true}
              overview={overview}
              t={t}
              onNotify={notify}
              refreshToken={libraryToken}
              onLibraryChanged={bumpLibrary}
            />
          )}
          {activeTab === 'automation' && (
            <AutomationRiskPanel
              section="automation"
              overview={overview}
              t={t}
              onNotify={notify}
              onOverviewChanged={loadOverview}
            />
          )}
          {activeTab === 'risk' && (
            <AutomationRiskPanel
              section="risk"
              overview={overview}
              t={t}
              onNotify={notify}
              onOverviewChanged={loadOverview}
            />
          )}
        </div>
      </div>

      {toast && (
        <div className="omnimux-ttsel-toast" role="status" data-error={toast.isError ? 'true' : 'false'}>
          {toast.message}
        </div>
      )}
    </div>
  )
}
