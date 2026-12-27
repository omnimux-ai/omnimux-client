import React from 'react'
import { ASSET_HUB_I18N_SPEC } from '@omnimux/client-shared/asset-hub-store'
import { UnifiedLibraryGrid } from '@omnimux/client-shared/library-flow'
import { UniversalLibraryCard } from '@omnimux/client-shared/library-flow/card'

function RefreshIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </svg>
  )
}

/**
 * 高密度素材网格与状态机渲染（AssetHubGrid）
 * 全面接入 UnifiedLibraryGrid 瀑布流，废弃私有 16:10 裁切卡片
 */
export function AssetHubGrid({
  activeTab,
  items = [],
  attachedIds = new Set(),
  loading = false,
  error = null,
  isSearching = false,
  isEn = false,
  onAttach,
  onRetry,
  onClearSearch,
  onPrimaryAction,
  actionLoading = false,
  actionDisabled = false,
}) {
  const emptyDict = isEn ? (ASSET_HUB_I18N_SPEC.emptyEn || ASSET_HUB_I18N_SPEC.empty) : ASSET_HUB_I18N_SPEC.empty
  const actionsDict = isEn ? (ASSET_HUB_I18N_SPEC.actionsEn || ASSET_HUB_I18N_SPEC.actions) : ASSET_HUB_I18N_SPEC.actions

  // 1. 全局加载中：骨架卡片波纹占位
  if (loading) {
    return (
      <div className="omx-hub-grid omx-hub-grid--skeleton" aria-busy="true" aria-label={isEn ? 'Loading…' : '正在加载…'}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="omx-hub-skeleton-card">
            <div className="omx-hub-skeleton-cover" />
            <div className="omx-hub-skeleton-line" />
            <div className="omx-hub-skeleton-sub" />
          </div>
        ))}
      </div>
    )
  }

  // 2. 网络错误状态
  if (error) {
    return (
      <div className="omx-hub-state" role="alert">
        <p className="omx-hub-state__msg">{emptyDict.error}</p>
        <button /* exempt-ui01: asset hub retry button */
          type="button"
          className="omx-hub-state__btn"
          onClick={onRetry}
        >
          <RefreshIcon />
          <span>{actionsDict.retry}</span>
        </button>
      </div>
    )
  }

  // 3. 搜索无结果
  if (isSearching && items.length === 0) {
    return (
      <div className="omx-hub-state">
        <p className="omx-hub-state__msg">{emptyDict.search}</p>
        <button /* exempt-ui01: asset hub clear search button */
          type="button"
          className="omx-hub-state__btn"
          onClick={onClearSearch}
        >
          <span>{actionsDict.clearSearch}</span>
        </button>
      </div>
    )
  }

  // 4. 空态
  if (items.length === 0) {
    let emptyText = emptyDict[activeTab] || (isEn ? 'No items yet' : '暂无素材')
    let actionBtnLabel = ''

    if (activeTab === 'assets') {
      emptyText = emptyDict.assets
      actionBtnLabel = actionsDict.upload
    } else if (activeTab === 'inspiration') {
      emptyText = emptyDict.inspiration
    } else if (activeTab === 'products') {
      emptyText = emptyDict.products
      actionBtnLabel = actionsDict.addProduct
    }

    return (
      <div className="omx-hub-state">
        <p className="omx-hub-state__msg">{emptyText}</p>
        {actionBtnLabel && (
          <button /* exempt-ui01: asset hub empty action button */
            type="button"
            className="omx-hub-state__btn"
            disabled={Boolean(actionDisabled || actionLoading)}
            aria-busy={actionLoading ? 'true' : undefined}
            onClick={onPrimaryAction}
          >
            {actionLoading ? <span className="omx-hub-action-spinner" aria-hidden="true" /> : null}
            <span>{actionBtnLabel}</span>
          </button>
        )}
      </div>
    )
  }

  // 5. 统一瀑布流网格渲染
  return (
    <UnifiedLibraryGrid
      items={items}
      attachedIds={attachedIds}
      onAttach={onAttach}
      options={{ minColWidth: 160, gap: 12, maxCols: 5, minCols: 2 }}
      className="omx-hub-flow-wrap"
      gridClassName="omx-hub-flow-grid"
      renderItem={(item, isSelected) => {
        if (item?.pending === true) {
          return (
            <div
              className="omx-asset-card omx-asset-card--pending"
              data-pending="true"
              aria-busy="true"
              aria-label={isEn ? `Uploading ${item.title || ''}` : `正在上传 ${item.title || ''}`}
            >
              <div className="omx-asset-card__cover">
                <span className="omx-hub-action-spinner" aria-hidden="true" />
              </div>
              <div className="omx-asset-card__meta">
                <span className="omx-asset-card__title" title={item.title || item.name || ''}>
                  {item.title || item.name || (isEn ? 'Uploading' : '上传中')}
                </span>
                <span className="omx-asset-card__sub">{isEn ? 'Uploading…' : '上传中…'}</span>
              </div>
            </div>
          )
        }
        return (
          <UniversalLibraryCard
            card={item}
            isSelected={isSelected}
            onAttach={onAttach}
          />
        )
      }}
    />
  )
}
