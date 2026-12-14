import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ComponentType, ReactNode } from 'react'

import { resolveKitLocale } from '../internal/locale.ts'
import { ModalCloseButton } from './ModalCloseButton.tsx'
import { PickerAddCard } from './PickerAddCard.tsx'
import { PickerCard } from './PickerCard.tsx'
import type { PickerMediaCardItem } from './PickerCard.tsx'
import { PickerEmptyBase } from './PickerEmpty.tsx'
import { PickerFallbackButton } from './PickerFallbackButton.tsx'
import type { PickerHostButtonComponent } from './PickerFallbackButton.tsx'
import { PickerFilterPills } from './PickerFilterPills.tsx'
import type { PickerFilterPillItem } from './PickerFilterPills.tsx'
import { PickerFooterBase } from './PickerFooter.tsx'
import { PickerHeaderTabs } from './PickerHeaderTabs.tsx'
import type { PickerHeaderTabItem } from './PickerHeaderTabs.tsx'
import { PickerSearchInput } from './PickerSearchInput.tsx'
import { PickerToolbar } from './PickerToolbar.tsx'
import { PICKER_DIALOG_CLASS, PICKER_MEDIA_VARIANT_CLASS, ensureMediaPickerStyles } from './contract.js'

export interface PickerHostDialogProps {
  open: boolean
  onClose: () => void
  title: string
  size?: 'sm' | 'md' | 'lg'
  className?: string
  closeLabel?: string
  footer?: ReactNode
  children?: ReactNode
}

export type PickerHostDialogComponent = ComponentType<PickerHostDialogProps>

export interface MediaPickerDialogItem extends PickerMediaCardItem {
  source?: string
  searchText?: string
  dedupeKey?: string
}

export interface MediaPickerDialogBaseProps {
  open: boolean
  onClose: () => void
  title: string
  tabs: readonly PickerHeaderTabItem[]
  defaultTab?: string
  tabsAriaLabel?: string
  items: readonly MediaPickerDialogItem[]
  multiple?: boolean
  maxSelect?: number
  occupied?: number
  alreadyIds?: ReadonlySet<string> | readonly string[]
  toolbarHint?: string
  pills?: readonly PickerFilterPillItem[]
  pillsAriaLabel?: string
  searchPlaceholder?: string
  searchAriaLabel?: string
  emptyText?: string
  emptySearchText?: string
  loadError?: string
  loading?: boolean
  loadingText?: string
  showUploadCard?: boolean
  uploadLabel?: string
  uploadDesc?: string
  accept?: string
  alreadyLabel?: string
  missingLabel?: string
  closeLabel?: string
  cancelLabel?: string
  confirmLabel?: string
  selectionMetaFormatter?: (info: { selectedCount: number; remaining: number; items: MediaPickerDialogItem[] }) => string
  onConfirm: (selected: MediaPickerDialogItem[]) => void | Promise<void>
  closeOnConfirm?: boolean
  quickConfirmOnDoubleClick?: boolean
  onUploadClick?: (triggerFileInput: () => void) => void
  onUploadFiles?: (files: File[]) => void
  headerLeading?: ReactNode
  headerExtra?: ReactNode
  activeTab?: string
  onTabChange?: (id: string) => void
  activePill?: string
  onPillChange?: (id: string) => void
  searchQuery?: string
  onSearchQueryChange?: (query: string) => void
  filterItemsLocally?: boolean
  hasMore?: boolean
  loadingMore?: boolean
  loadMoreLabel?: string
  loadingMoreLabel?: string
  onLoadMore?: () => void
  className?: string
  DialogComponent?: PickerHostDialogComponent
  ButtonComponent?: PickerHostButtonComponent
}

function includesCaseInsensitive(haystack: string | undefined, needle: string): boolean {
  return Boolean(haystack && haystack.toLowerCase().includes(needle))
}

function getSelectionKey(item: MediaPickerDialogItem): string {
  return item.dedupeKey || item.id
}

function FallbackPickerDialog({ open, title, className, footer, children }: PickerHostDialogProps) {
  if (!open) return null
  return (
    <div role="dialog" className={className} aria-label={title}>
      {children}
      {footer}
    </div>
  )
}

/**
 * OmniMux 统一媒体/参考素材选择弹窗底座（支持注入宿主 DialogComponent 与 ButtonComponent，保持零 primitives 依赖）
 */
export function MediaPickerDialogBase({
  open,
  onClose,
  title,
  tabs,
  defaultTab = 'all',
  tabsAriaLabel,
  items,
  multiple = false,
  maxSelect,
  occupied = 0,
  alreadyIds,
  toolbarHint,
  pills,
  pillsAriaLabel,
  searchPlaceholder,
  searchAriaLabel,
  emptyText,
  emptySearchText,
  loadError,
  loading = false,
  loadingText,
  showUploadCard = true,
  uploadLabel,
  uploadDesc,
  accept,
  alreadyLabel,
  missingLabel,
  closeLabel,
  cancelLabel,
  confirmLabel,
  selectionMetaFormatter,
  onConfirm,
  closeOnConfirm = true,
  quickConfirmOnDoubleClick,
  onUploadClick,
  onUploadFiles,
  headerLeading,
  headerExtra,
  activeTab: controlledActiveTab,
  onTabChange,
  activePill: controlledActivePill,
  onPillChange,
  searchQuery: controlledSearchQuery,
  onSearchQueryChange,
  filterItemsLocally = true,
  hasMore = false,
  loadingMore = false,
  loadMoreLabel,
  loadingMoreLabel,
  onLoadMore,
  className = '',
  DialogComponent = FallbackPickerDialog,
  ButtonComponent,
}: MediaPickerDialogBaseProps) {
  const isEn = resolveKitLocale() === 'en'
  const [internalActiveTab, setInternalActiveTab] = useState(defaultTab)
  const [internalActivePill, setInternalActivePill] = useState('all')
  const [internalSearchQuery, setInternalSearchQuery] = useState('')
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const wasOpenRef = useRef(false)
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const selectedItemMapRef = useRef<Map<string, MediaPickerDialogItem>>(new Map())

  const activeTab = controlledActiveTab !== undefined ? controlledActiveTab : internalActiveTab
  const activePill = controlledActivePill !== undefined ? controlledActivePill : internalActivePill
  const searchQuery = controlledSearchQuery !== undefined ? controlledSearchQuery : internalSearchQuery

  const setActiveTab = (next: string) => {
    if (controlledActiveTab === undefined) setInternalActiveTab(next)
    onTabChange?.(next)
  }

  const setActivePill = (next: string) => {
    if (controlledActivePill === undefined) setInternalActivePill(next)
    onPillChange?.(next)
  }

  const setSearchQuery = (next: string) => {
    if (controlledSearchQuery === undefined) setInternalSearchQuery(next)
    onSearchQueryChange?.(next)
  }

  useEffect(() => {
    ensureMediaPickerStyles()
  }, [])

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      selectedItemMapRef.current.clear()
      setBusy(false)
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      const currentTabs = tabsRef.current
      const validTab = currentTabs.some((tab) => tab.id === defaultTab) ? defaultTab : (currentTabs[0]?.id ?? 'all')
      if (controlledActiveTab === undefined) setInternalActiveTab(validTab)
      if (controlledActivePill === undefined) setInternalActivePill('all')
      if (controlledSearchQuery === undefined) setInternalSearchQuery('')
      selectedItemMapRef.current.clear()
      setSelectedKeys([])
      setBusy(false)
    }
  }, [open, defaultTab, controlledActiveTab, controlledActivePill, controlledSearchQuery])

  useEffect(() => {
    if (!open || controlledActiveTab !== undefined) return
    setInternalActiveTab((cur) => (
      tabs.some((tab) => tab.id === cur)
        ? cur
        : (tabs.some((tab) => tab.id === defaultTab) ? defaultTab : (tabs[0]?.id ?? 'all'))
    ))
  }, [open, tabs, defaultTab, controlledActiveTab])

  const alreadySet = useMemo(() => {
    if (!alreadyIds) return new Set<string>()
    return alreadyIds instanceof Set ? alreadyIds : new Set<string>(alreadyIds)
  }, [alreadyIds])

  const effectiveMax = multiple
    ? (maxSelect !== undefined && Number.isFinite(Number(maxSelect)) ? Math.max(0, Number(maxSelect)) : Infinity)
    : 1

  const effectiveOccupied = multiple ? Math.max(0, Number(occupied) || 0) : 0

  const isItemAlready = (item: MediaPickerDialogItem) => (
    alreadySet.has(item.id) || alreadySet.has(getSelectionKey(item)) || Boolean(item.alreadyAdded)
  )

  const filteredItems = useMemo(() => {
    if (!filterItemsLocally) return [...items]
    const query = searchQuery.trim().toLowerCase()
    return items.filter((item) => {
      if (activeTab !== 'all' && item.source !== activeTab) return false
      if (activePill !== 'all' && !includesCaseInsensitive(item.searchText, activePill.toLowerCase())) return false
      if (!query) return true
      return (
        includesCaseInsensitive(item.title, query)
        || includesCaseInsensitive(item.subtitle, query)
        || includesCaseInsensitive(item.badgeLabel, query)
        || includesCaseInsensitive(item.searchText, query)
        || includesCaseInsensitive(item.id, query)
      )
    })
  }, [items, activeTab, activePill, searchQuery, filterItemsLocally])

  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys])

  const selectedItems = useMemo(() => {
    const itemsByKey = new Map<string, MediaPickerDialogItem>()
    for (const item of items) {
      const key = getSelectionKey(item)
      if (!itemsByKey.has(key)) itemsByKey.set(key, item)
      if (selectedKeySet.has(key)) selectedItemMapRef.current.set(key, item)
    }
    const seen = new Set<string>()
    const result: MediaPickerDialogItem[] = []
    for (const key of selectedKeys) {
      if (seen.has(key)) continue
      const item = itemsByKey.get(key) || selectedItemMapRef.current.get(key)
      if (!item || isItemAlready(item)) continue
      seen.add(key)
      result.push(item)
    }
    return result
  }, [items, selectedKeys, selectedKeySet, alreadySet])

  const remaining = Number.isFinite(effectiveMax)
    ? Math.max(0, effectiveMax - effectiveOccupied - selectedItems.length)
    : Infinity

  const toggleItem = (item: MediaPickerDialogItem) => {
    if (isItemAlready(item)) return
    const key = getSelectionKey(item)
    if (!multiple) {
      setSelectedKeys((prev) => {
        if (prev.length === 1 && prev[0] === key) {
          selectedItemMapRef.current.delete(key)
          return []
        }
        selectedItemMapRef.current.clear()
        selectedItemMapRef.current.set(key, item)
        return [key]
      })
      return
    }
    const byKey = new Map<string, MediaPickerDialogItem>()
    for (const entry of items) {
      const entryKey = getSelectionKey(entry)
      if (!byKey.has(entryKey)) byKey.set(entryKey, entry)
    }
    setSelectedKeys((prev) => {
      if (prev.includes(key)) {
        selectedItemMapRef.current.delete(key)
        return prev.filter((k) => k !== key)
      }
      const activeCount = prev.reduce((sum, k) => {
        const cached = byKey.get(k) || selectedItemMapRef.current.get(k)
        return sum + (cached && !isItemAlready(cached) ? 1 : 0)
      }, 0)
      const left = Number.isFinite(effectiveMax)
        ? Math.max(0, effectiveMax - effectiveOccupied - activeCount)
        : Infinity
      if (left <= 0) return prev
      selectedItemMapRef.current.set(key, item)
      return [...prev, key]
    })
  }

  const commitItems = async (picked: MediaPickerDialogItem[]) => {
    if (busy || picked.length === 0) return
    setBusy(true)
    try {
      await onConfirm(picked)
      if (closeOnConfirm) onClose()
    } finally {
      setBusy(false)
    }
  }

  const allowDoubleClick = quickConfirmOnDoubleClick ?? !multiple
  const triggerFileInput = () => {
    fileInputRef.current?.click()
  }

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : []
    event.target.value = ''
    if (files.length > 0) onUploadFiles?.(files)
  }

  const resolvedCloseLabel = closeLabel || (isEn ? 'Close' : '关闭')
  const resolvedCancelLabel = cancelLabel || (isEn ? 'Cancel' : '取消')
  const resolvedConfirmLabel = confirmLabel || (isEn ? (multiple ? 'Confirm add' : 'Use selected') : (multiple ? '确认添加' : '确认使用'))
  const resolvedAlreadyLabel = alreadyLabel || (isEn ? 'Added' : '已添加')
  const resolvedMissingLabel = missingLabel || (isEn ? 'Missing' : '素材缺失')
  const resolvedUploadLabel = uploadLabel || (isEn ? 'Local upload' : '本地上传')
  const resolvedUploadDesc = uploadDesc ?? (isEn ? 'Click or drop file' : '点击或拖拽文件')
  const resolvedSearchPlaceholder = searchPlaceholder || (isEn ? 'Search references…' : '搜索参考素材…')

  const defaultMeta = (() => {
    if (selectionMetaFormatter) {
      return selectionMetaFormatter({
        selectedCount: selectedItems.length,
        remaining,
        items: selectedItems,
      })
    }
    if (multiple) {
      if (Number.isFinite(remaining)) {
        return isEn
          ? `${selectedItems.length} selected, ${remaining} left`
          : `已选 ${selectedItems.length} 项，还可添加 ${remaining} 项`
      }
      return isEn ? `${selectedItems.length} selected` : `已选 ${selectedItems.length} 项`
    }
    const firstSelected = selectedItems[0]
    if (firstSelected) {
      return isEn
        ? `Selected ${firstSelected.title || '1 item'}`
        : `已选 ${firstSelected.title || '1 项'}`
    }
    return isEn ? 'Select 1 reference item' : '请选择 1 项参考素材'
  })()

  const hasSearch = searchQuery.trim().length > 0
  const showUploadInGrid = showUploadCard && !hasSearch
  const HostDialog = DialogComponent
  const buttonInject = ButtonComponent ? { ButtonComponent } : {}
  const LoadMoreButton = ButtonComponent || PickerFallbackButton

  return (
    <HostDialog
      open={open}
      onClose={onClose}
      title={title}
      size="lg"
      className={`${PICKER_DIALOG_CLASS} ${PICKER_MEDIA_VARIANT_CLASS} ${className}`.trim()}
      closeLabel={resolvedCloseLabel}
      footer={(
        <PickerFooterBase
          meta={defaultMeta}
          cancelLabel={resolvedCancelLabel}
          confirmLabel={resolvedConfirmLabel}
          onCancel={onClose}
          onConfirm={() => { void commitItems(selectedItems) }}
          confirmDisabled={busy || selectedItems.length === 0}
          busy={busy}
          {...buttonInject}
        />
      )}
    >
      <div className="omx-media-pick">
        <ModalCloseButton onClose={onClose} placement="external" ariaLabel={resolvedCloseLabel} />

        <PickerHeaderTabs
          tabs={tabs}
          activeTab={activeTab}
          onTabChange={setActiveTab}
          leading={headerLeading}
          extra={headerExtra}
          {...(tabsAriaLabel ? { ariaLabel: tabsAriaLabel } : {})}
        />

        <PickerToolbar>
          {pills && pills.length > 0 ? (
            <PickerFilterPills
              pills={pills}
              activePill={activePill}
              onPillChange={setActivePill}
              {...(pillsAriaLabel ? { ariaLabel: pillsAriaLabel } : {})}
            />
          ) : (
            <div className="omx-picker-hint" title={toolbarHint}>
              {toolbarHint || ''}
            </div>
          )}

          <PickerSearchInput
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder={resolvedSearchPlaceholder}
            ariaLabel={searchAriaLabel || resolvedSearchPlaceholder}
            clearAriaLabel={isEn ? 'Clear search' : '清空搜索'}
          />
        </PickerToolbar>

        <input
          ref={fileInputRef}
          className="omx-picker-sr-only"
          tabIndex={-1}
          aria-hidden="true"
          type="file"
          multiple={Boolean(multiple)}
          accept={accept}
          onChange={handleFileInputChange}
        />

        <div className="omx-media-pick__scroll">
          {loading ? (
            <PickerEmptyBase
              loading
              loadingText={loadingText || (isEn ? 'Loading references…' : '正在加载素材…')}
              {...buttonInject}
            />
          ) : (hasSearch && filteredItems.length === 0) || (!showUploadInGrid && filteredItems.length === 0) ? (
            <PickerEmptyBase
              emptyText={hasSearch
                ? (emptySearchText || (isEn ? 'No matching references. Try another keyword or tab.' : '未找到匹配的素材，请尝试更换关键词或分类。'))
                : (emptyText || (isEn ? 'No references yet.' : '暂无可选素材。'))}
              {...buttonInject}
            />
          ) : (
            <div className="omx-media-pick__grid">
              {showUploadInGrid ? (
                <PickerAddCard
                  label={resolvedUploadLabel}
                  desc={resolvedUploadDesc}
                  onClick={() => {
                    if (onUploadClick) onUploadClick(triggerFileInput)
                    else triggerFileInput()
                  }}
                  {...(onUploadFiles ? { onDropFiles: onUploadFiles } : {})}
                />
              ) : null}

              {filteredItems.map((item) => {
                const isAlready = isItemAlready(item)
                const isSelected = selectedKeySet.has(getSelectionKey(item))
                const disableNew = !isSelected && !isAlready && multiple && Number.isFinite(remaining) && remaining <= 0
                return (
                  <PickerCard
                    key={item.id}
                    item={item}
                    selected={isSelected}
                    alreadyAdded={isAlready}
                    disabled={disableNew}
                    alreadyLabel={resolvedAlreadyLabel}
                    missingLabel={resolvedMissingLabel}
                    onToggle={toggleItem}
                    {...(allowDoubleClick ? {
                      onDoubleClick: (pickedItem: MediaPickerDialogItem) => {
                        if (!isItemAlready(pickedItem)) {
                          void commitItems([pickedItem])
                        }
                      },
                    } : {})}
                  />
                )
              })}
            </div>
          )}

          {loadError && !loading && filteredItems.length > 0 ? (
            <div className="omx-picker-load-error" role="status">
              {loadError}
            </div>
          ) : null}

          {hasMore && !loading && filteredItems.length > 0 ? (
            <div className="omx-picker-load-more">
              <LoadMoreButton
                variant="outline"
                size="sm"
                disabled={Boolean(loadingMore)}
                onClick={() => onLoadMore?.()}
              >
                {loadingMore
                  ? (loadingMoreLabel || (isEn ? 'Loading…' : '正在加载…'))
                  : (loadMoreLabel || (isEn ? 'Load more' : '加载更多'))}
              </LoadMoreButton>
            </div>
          ) : null}
        </div>
      </div>
    </HostDialog>
  )
}
