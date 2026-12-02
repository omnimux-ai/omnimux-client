import { useEffect, useState } from 'react'
import { Divider, PageHeader } from 'dsh-ui-kit'
import { injectPublishStyles } from './styles.js'
import { usePublishFeed } from './usePublishFeed.js'
import { PublishActionRow } from './views/PublishActionRow.jsx'
import { PublishControlBar } from './views/PublishControlBar.jsx'
import { PublishViewport } from './views/PublishViewport.jsx'
import { PublishOverlays, PublishDeleteConfirmModal, PublishBatchDeleteConfirmModal } from './views/PublishOverlays.jsx'

const TAB_ID = 'omnimux-publish:library'
const ACCOUNTS_TAB_ID = 'omnimux-accounts:library'

function createBatchActions(feed) {
  return {
    onToggleAll: feed.handleToggleAll,
    onBatchRetry: feed.handleBatchRetry,
    onBatchDeleteDrafts: feed.handleBatchDeleteDrafts,
    onExitBatch: () => {
      feed.setIsBatchMode(false)
      feed.handleToggleAll?.(false)
    },
  }
}

function createItemActions(feed, setView) {
  return {
    onToggleSelect: feed.handleToggleSelect,
    onView: (record) => setView({ name: 'detail', recordId: String(record.id) }),
    onEdit: (record) => setView({ name: 'composer', draftId: String(record.id) }),
    onDelete: feed.setPendingDelete,
    onRetry: feed.handleSingleRetry,
  }
}

export function PublishStageContent(props) {
  const { t, feed, viewMode, setViewMode, setView, onManageAccounts } = props
  return (
    <>
      <PublishActionRow
        t={t}
        onNew={() => setView({ name: 'composer' })}
        onToggleBatch={() => feed.setIsBatchMode((prev) => !prev)}
        onExport={feed.handleExport}
        onManageAccounts={onManageAccounts}
      />
      <Divider />
      <PublishControlBar
        t={t}
        tab={feed.tab}
        counts={feed.counts}
        onTabChange={feed.setTab}
        searchQuery={feed.searchQuery}
        onSearchChange={feed.setSearchQuery}
        sortOption={feed.sortOption}
        onSortChange={feed.setSortOption}
        typeFilter={feed.typeFilter}
        onTypeChange={feed.setTypeFilter}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
      />
    </>
  )
}

export function PublishStageModals(props) {
  const { t, feed, view, setView, onManageAccounts } = props
  return (
    <>
      <PublishOverlays
        t={t}
        view={view}
        onBack={() => setView({ name: 'list' })}
        onManageAccounts={onManageAccounts}
        onSubmitted={(recordId) => {
          setView({ name: 'detail', recordId })
          feed.startTracking()
        }}
        onSaved={feed.loadList}
        onChanged={() => {
          void feed.loadList()
          feed.startTracking()
        }}
        detailTick={feed.detailTick}
      />
      <PublishDeleteConfirmModal
        t={t}
        pendingDelete={feed.pendingDelete}
        busyDelete={feed.busyDelete}
        onClose={() => feed.setPendingDelete(null)}
        onConfirm={feed.confirmDelete}
      />
      <PublishBatchDeleteConfirmModal
        t={t}
        open={Boolean(feed.pendingBatchDelete)}
        count={Array.isArray(feed.records)
          ? feed.records.filter((r) => feed.selectedIds?.has(String(r.id)) && r.status === 'draft').length
          : 0}
        busy={Boolean(feed.busyBatchDelete)}
        onClose={() => feed.setPendingBatchDelete?.(false)}
        onConfirm={() => { void feed.confirmBatchDeleteDrafts?.() }}
      />
    </>
  )
}

/**
 * Publish workbench tab component in dsh-better-sidebar.
 * Account management routes to the unified `omnimux-accounts:library` hub tab.
 * @param {{
 *   t: (key: string) => string,
 *   stage?: { getSnapshot: () => boolean, subscribe: Function, set: Function },
 *   store?: { reduce?: Function, getSnapshot?: Function },
 *   visible?: boolean,
 * }} props
 */
export function PublishStage(props) {
  const { t, stage, store, visible = true } = props
  useEffect(() => { injectPublishStyles() }, [])
  const everOpened = true

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!api || typeof api.attachStore !== 'function' || !store) return undefined
    api.attachStore(store)
    return () => { api.detachStore?.(store) }
  }, [store])

  const [viewMode, setViewMode] = useState('grid')
  const [view, setView] = useState({ name: 'list' })
  const feed = usePublishFeed({ open: visible, view, t })
  const batchActions = createBatchActions(feed)
  const itemActions = createItemActions(feed, setView)
  const handleManageAccounts = () => {
    feed.setIsBatchMode?.(false)
    setView({ name: 'list' })
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (api && typeof api.open === 'function') {
      api.open({ tabId: ACCOUNTS_TAB_ID })
    }
  }

  return (
    <div
      role="region"
      aria-label={t('title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-publish-stage omx-stage-scroll"
      data-visible={visible ? 'true' : 'false'}
      style={{
        display: visible ? 'flex' : 'none',
        position: 'relative',
        width: '100%',
        height: '100%',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <PageHeader
        title={t('title')}
      />
      {/* 吸附栈：操作行与控制栏，随整页滚动到顶后固定 */}
      <div className="omx-stage-sticky">
        <PublishStageContent
          t={t}
          feed={feed}
          viewMode={viewMode}
          setViewMode={setViewMode}
          setView={setView}
          onManageAccounts={handleManageAccounts}
        />
      </div>
      <PublishViewport
        t={t}
        viewMode={viewMode}
        filteredRecords={feed.filteredRecords}
        listLoading={Boolean(feed.listLoading)}
        listError={String(feed.listError || '')}
        onRetryLoad={() => { void feed.loadList?.() }}
        selectedIds={feed.selectedIds}
        isBatchMode={feed.isBatchMode}
        toastMsg={feed.toastMsg}
        batchActions={batchActions}
        itemActions={itemActions}
      />
      <PublishStageModals t={t} feed={feed} view={view} setView={setView} onManageAccounts={handleManageAccounts} />
    </div>
  )
}
