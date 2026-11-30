import { useState } from 'react'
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

/** Product tab uses the same MediaCard and tray styles as the local asset tab. */
export function ProductGrid({ t, products, emptyLabel, emptyActionLabel, emptyAction, showEmptyAction = true, onEmptyAction, onOpen, onAddToChat, selectedIds, onToggleSelect }) {
  const translate = typeof t === 'function' ? t : () => ''
  const safeEmptyLabel = emptyLabel || translate('empty.all')
  const safeEmptyActionLabel = emptyActionLabel ?? translate('add.button')
  if (products.length === 0) {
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

  const addLabel = translate('add.chatButton') || '添加到会话'
  const selectLabel = translate('select.toggle')
  return (
    <div className="omnimux-assets-local-grid omnimux-products-grid">
      {products.map((product) => {
        const { cover } = product
        const src = cover?.kind === 'image' && cover.id ? previewUrl(product.id, cover.id) : ''
        const digital = product.kind === 'digital'
        const selected = selectedIds?.has(product.id)
        const subtitle = digital
          ? product.link || product.brand_strategy?.brand_basic_info?.product?.name || product.description
          : product.selling_points || product.description
        return (
          <MediaCard
            key={product.id}
            className="omnimux-assets-focusable omnimux-assets-card omnimux-assets-card--tray omnimux-products-card"
            selected={selected}
            onClick={onOpen ? () => onOpen(product) : undefined}
            coverNode={(
              <div className="omnimux-assets-card-thumb">
                <ProductCover key={src} src={src} digital={digital} />
                {onToggleSelect ? (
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
                {onAddToChat ? (
                  <div className="omnimux-assets-card-corner">
                    <IconButton
                      variant="ghost"
                      size="xs"
                      className="omnimux-assets-quick-add"
                      aria-label={addLabel}
                      title={addLabel}
                      onKeyDown={stopCardActivation}
                      onClick={(event) => { event.stopPropagation(); onAddToChat(product) }}
                    >
                      <ChatIcon size={13} />
                    </IconButton>
                  </div>
                ) : null}
              </div>
            )}
            title={(
              <div className="omnimux-assets-card-head">
                <span className="omnimux-assets-card-title" title={product.name}>{product.name}</span>
              </div>
            )}
            subtitle={subtitle || '—'}
          />
        )
      })}
    </div>
  )
}
