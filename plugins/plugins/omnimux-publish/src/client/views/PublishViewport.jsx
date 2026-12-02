import { useMemo, useState } from 'react'
import { Button } from 'dsh-ui-kit'
import { displayStatus } from '../status-display.js'
import { RecordsTable } from './RecordsTable.jsx'
import { GridView } from './GridView.jsx'

export function PublishBatchBar(props) {
  const {
    t, selectedCount, totalFiltered, draftCount = 0, failedCount = 0, isBatchMode,
    onToggleAll, onBatchRetry, onBatchDeleteDrafts, onExitBatch,
  } = props
  const isAllSelected = selectedCount > 0 && selectedCount === totalFiltered
  const empty = selectedCount === 0
  return (
    <div className="omnimux-publish-batch-bar">
      <span>{t('action.selectedCount').replace('{count}', String(selectedCount))}</span>
      <div className="omnimux-publish-batch-actions">
        <Button size="xs" variant="outline" disabled={totalFiltered === 0} onClick={() => onToggleAll(!isAllSelected)}>
          {isAllSelected ? t('action.clearAll') : t('action.selectAll')}
        </Button>
        {failedCount > 0 ? (
          <Button size="xs" variant="outline" onClick={onBatchRetry}>
            {t('action.batchRetry')}
          </Button>
        ) : null}
        {draftCount > 0 ? (
          <Button size="xs" variant="outline" onClick={onBatchDeleteDrafts}>
            {t('action.batchDeleteDrafts')}
          </Button>
        ) : null}
        {!empty && draftCount === 0 && failedCount === 0 ? (
          <span className="omnimux-publish-batch-note">{t('action.noBatchActions')}</span>
        ) : null}
        <Button size="xs" variant="ghost" onClick={onExitBatch}>
          {isBatchMode ? t('action.exitBatch') : t('action.clearSelection')}
        </Button>
      </div>
    </div>
  )
}

function sortTableRecords(records, tableSort) {
  if (!tableSort) return records
  const copy = [...records]
  const dir = tableSort.order === 'asc' ? 1 : -1
  copy.sort((a, b) => {
    if (tableSort.field === 'status') {
      return String(displayStatus(a) || '').localeCompare(String(displayStatus(b) || '')) * dir
    }
    const ta = String(a?.submitted_at || a?.updated_at || a?.created_at || '')
    const tb = String(b?.submitted_at || b?.updated_at || b?.created_at || '')
    return ta.localeCompare(tb) * dir
  })
  return copy
}

function renderTable(props) {
  const { t, filteredRecords, selectedIds, batchActions, itemActions, sortField, sortOrder, onSort } = props
  return (
    <RecordsTable
      t={t}
      records={filteredRecords}
      selectedIds={selectedIds}
      onToggleSelect={itemActions.onToggleSelect}
      onToggleAll={batchActions.onToggleAll}
      onView={itemActions.onView}
      onEdit={itemActions.onEdit}
      onDelete={itemActions.onDelete}
      onRetry={itemActions.onRetry}
      sortField={sortField}
      sortOrder={sortOrder}
      onSort={onSort}
    />
  )
}

function renderGrid(props) {
  const { t, filteredRecords, selectedIds, isBatchMode, itemActions } = props
  return (
    <GridView
      t={t}
      records={filteredRecords}
      selectedIds={selectedIds}
      isBatchMode={isBatchMode}
      onToggleSelect={itemActions.onToggleSelect}
      onOpen={itemActions.onView}
      onEdit={itemActions.onEdit}
      onDelete={itemActions.onDelete}
      onRetry={itemActions.onRetry}
    />
  )
}

export function PublishViewContent(props) {
  const { viewMode } = props
  if (viewMode === 'table') return renderTable(props)
  return renderGrid(props)
}

export function shouldShowBatchBar(isBatchMode, selectedCount) {
  return Boolean(isBatchMode) || selectedCount > 0
}

export function countSelectedByKind(records, selectedIds) {
  let draftCount = 0
  let failedCount = 0
  for (const record of records) {
    if (!selectedIds.has(String(record.id))) continue
    if (record.status === 'draft') draftCount += 1
    if (Array.isArray(record.subtasks) && record.subtasks.some((task) => String(task.status || '') === 'failed')) failedCount += 1
  }
  return { draftCount, failedCount }
}

export function PublishViewport(props) {
  const {
    t,
    toastMsg,
    isBatchMode,
    selectedIds,
    filteredRecords,
    listLoading = false,
    listError = '',
    onRetryLoad,
    batchActions,
  } = props
  const [tableSort, setTableSort] = useState(null)
  const displayRecords = useMemo(
    () => sortTableRecords(filteredRecords, tableSort),
    [filteredRecords, tableSort],
  )
  const { draftCount, failedCount } = countSelectedByKind(displayRecords, selectedIds)

  const handleSort = (field) => {
    setTableSort((prev) => {
      if (prev && prev.field === field) {
        return { field, order: prev.order === 'asc' ? 'desc' : 'asc' }
      }
      return { field, order: 'desc' }
    })
  }

  return (
    <main className="omnimux-publish-viewport">
      {toastMsg ? <div className="omnimux-publish-toast" role="status" aria-live="polite">{toastMsg}</div> : null}
      {shouldShowBatchBar(isBatchMode, selectedIds.size) ? (
        <PublishBatchBar
          t={t}
          selectedCount={selectedIds.size}
          totalFiltered={displayRecords.length}
          draftCount={draftCount}
          failedCount={failedCount}
          isBatchMode={isBatchMode}
          onToggleAll={batchActions.onToggleAll}
          onBatchRetry={batchActions.onBatchRetry}
          onBatchDeleteDrafts={batchActions.onBatchDeleteDrafts}
          onExitBatch={batchActions.onExitBatch}
        />
      ) : null}
      {listError ? (
        <div className="omnimux-publish-empty-card" role="alert">
          <div className="omnimux-publish-empty-title">
            {listError === 'need_login' ? t('records.needLoginLoad') : t('records.loadFailed')}
          </div>
          {typeof onRetryLoad === 'function' ? (
            <Button variant="outline" size="sm" onClick={onRetryLoad}>
              {t('records.retry')}
            </Button>
          ) : null}
        </div>
      ) : listLoading && displayRecords.length === 0 ? (
        <div className="omnimux-publish-empty-card" role="status">
          <div className="omnimux-publish-empty-hint">{t('loading')}</div>
        </div>
      ) : (
        <PublishViewContent
          {...props}
          filteredRecords={displayRecords}
          sortField={tableSort?.field ?? 'date'}
          sortOrder={tableSort?.order ?? 'desc'}
          onSort={handleSort}
        />
      )}
    </main>
  )
}
