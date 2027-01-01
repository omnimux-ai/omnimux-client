import { useEffect, useRef, useState } from 'react'
import { Button, IconButton, MediaCard } from 'dsh-ui-kit'
import { previewUrl } from './api.js'
import { BoxIcon, CheckIcon, ChatIcon, SparkIcon } from './icons.jsx'

function ProductCover({ src, digital }) {
  const [broken, setBroken] = useState(false)
  if (src && !broken) {
    return (
      <img
        src={src}
        className="omnimux-assets-card-media"
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setBroken(true)}
      />
    )
  }

  const Icon = digital ? SparkIcon : BoxIcon
  return (
    <span className="omnimux-assets-card-placeholder" aria-hidden="true">
      <Icon size={22} />
    </span>
  )
}

function stopCardActivation(event) {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
}

function ProductChatButton({ translate, product, onAddToChat }) {
  const [recentAdded, setRecentAdded] = useState(false)
  const timerRef = useRef(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const label = recentAdded
    ? (translate('card.addedToChat') || '已加入')
    : (translate('add.chatButton') || '加入对话')

  return (
    <IconButton
      variant="ghost"
      size="xs"
      className="omnimux-assets-quick-add"
      aria-label={label}
      title={label}
      onKeyDown={stopCardActivation}
      onClick={async (event) => {
        event.stopPropagation()
        if (typeof onAddToChat !== 'function') return
        try {
          const result = await onAddToChat(product)
          if (!mountedRef.current || (result && result.ok === false)) return
          setRecentAdded(true)
          if (timerRef.current) clearTimeout(timerRef.current)
          timerRef.current = setTimeout(() => {
            if (mountedRef.current) setRecentAdded(false)
          }, 1600)
        } catch (err) {
          console.warn('[omnimux-products] add product to chat failed:', err)
        }
      }}
    >
      {recentAdded ? <CheckIcon size={13} /> : <ChatIcon size={13} />}
    </IconButton>
  )
}

/**
 * Product tab uses the same MediaCard and tray styles as the local asset tab.
 * @param {{
 *   t?: (key: string) => string,
 *   products: any[],
 *   emptyLabel?: string,
 *   emptyActionLabel?: string,
 *   emptyAction?: import('react').ReactNode,
 *   showEmptyAction?: boolean,
 *   onEmptyAction?: () => void,
 *   onOpen?: (product: any) => void,
 *   onOpenTopics?: (product: any, trigger: HTMLButtonElement) => void,
 *   onAddToChat?: (product: any) => any,
 *   selectedIds?: Set<string>,
 *   onToggleSelect?: (product: any) => void,
 * }} props
 */
export function ProductGrid({ t, products, emptyLabel, emptyActionLabel, emptyAction, showEmptyAction = true, onEmptyAction, onOpen, onOpenTopics, onAddToChat, onRetryImport, onDeleteProduct, selectedIds, onToggleSelect }) {
  const translate = typeof t === 'function' ? t : () => ''
  const safeEmptyLabel = emptyLabel || translate('empty.all')
  const safeEmptyActionLabel = emptyActionLabel ?? translate('add.button')
  if (products.length === 0) {
    // 空状态的创建入口与动作行同源：宿主给一个现成的节点就用它（形态分流菜单），
    // 没给才退回单按钮的老形态。
    const action = emptyAction ?? (safeEmptyActionLabel && onEmptyAction ? (
      <Button variant="primary" size="sm" onClick={onEmptyAction}>
        {safeEmptyActionLabel}
      </Button>
    ) : null)
    return (
      <div className="omnimux-products-empty">
        <p>{safeEmptyLabel}</p>
        {showEmptyAction ? action : null}
      </div>
    )
  }

  const selectLabel = translate('select.toggle')
  return (
    <div className="omnimux-assets-local-grid omnimux-products-grid">
      {products.map((product) => {
        const { cover } = product
        const src = cover?.kind === 'image' && cover.id ? previewUrl(product.id, cover.id) : ''
        const digital = product.kind === 'digital'
        const isImporting = product.status === 'importing'
        const isImportFailed = product.status === 'import_failed'
        const selected = selectedIds?.has(product.id)
        const subtitle = isImporting
          ? (translate('import.statusImporting') || '正在导入…')
          : isImportFailed
            ? (product.import_error || translate('import.statusFailed') || '导入失败')
            : digital
              ? product.link || product.brand_strategy?.brand_basic_info?.product?.name || product.description
              : product.selling_points || product.description
        return (
          <MediaCard
            key={product.id}
            className={`omnimux-assets-focusable omnimux-assets-card omnimux-assets-card--tray omnimux-products-card${isImporting ? ' omnimux-products-state-importing' : ''}${isImportFailed ? ' omnimux-products-state-import-failed' : ''}`}
            data-status={product.status || 'active'}
            selected={selected}
            onClick={onOpen && !isImporting && !isImportFailed ? () => onOpen(product) : undefined}
            coverNode={(
              <div className="omnimux-assets-card-thumb">
                <ProductCover key={src} src={src} digital={digital} />
                {onToggleSelect && !isImporting ? (
                  <IconButton
                    variant="ghost"
                    size="xs"
                    className="omnimux-assets-check"
                    data-selected={selected ? 'true' : 'false'}
                    aria-label={selectLabel}
                    aria-pressed={Boolean(selected)}
                    title=""
                    onKeyDown={stopCardActivation}
                    onClick={(event) => { event.stopPropagation(); onToggleSelect(product) }}
                  >
                    {selected ? <CheckIcon size={12} /> : <span />}
                  </IconButton>
                ) : null}
                {onAddToChat && !isImporting && !isImportFailed ? (
                  <div className="omnimux-assets-card-corner">
                    <ProductChatButton translate={translate} product={product} onAddToChat={onAddToChat} />
                  </div>
                ) : null}
              </div>
            )}
            title={(
              <div className="omnimux-assets-card-head">
                <span className="omnimux-assets-card-title" title={product.name}>{product.name}</span>
              </div>
            )}
            subtitle={subtitle || undefined}
            footer={isImportFailed && (onRetryImport || onDeleteProduct) ? (
              <div className="omnimux-products-import-actions" onClick={(e) => e.stopPropagation()}>
                {onRetryImport ? (
                  <Button variant="secondary" size="xs" onClick={() => onRetryImport(product)}>
                    {translate('import.retry') || '重试'}
                  </Button>
                ) : null}
                {onDeleteProduct ? (
                  <Button variant="ghost" size="xs" onClick={() => onDeleteProduct(product)}>
                    {translate('import.delete') || '删除'}
                  </Button>
                ) : null}
              </div>
            ) : onOpenTopics && !isImporting && !isImportFailed ? (
              <Button
                variant="ghost"
                size="xs"
                className="omnimux-products-topics-entry"
                aria-label={translate('topics.openFor').replace('{name}', () => product.name)}
                onKeyDown={stopCardActivation}
                onClick={(event) => {
                  event.stopPropagation()
                  onOpenTopics(product, event.currentTarget)
                }}
              >
                {translate('topics.title')}
              </Button>
            ) : undefined}
          />
        )
      })}
    </div>
  )
}
