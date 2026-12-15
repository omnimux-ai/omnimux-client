import { useEffect, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { resolveKitLocale } from '../internal/locale.ts'

export interface PickerMediaCardItem {
  id: string
  title: string
  subtitle?: string
  badgeLabel?: string
  url: string
  thumbUrl?: string
  mediaKind?: 'image' | 'video'
  missing?: boolean
  alreadyAdded?: boolean
  disabled?: boolean
  mime?: string
  sizeBytes?: number
  raw?: unknown
}

export interface PickerCardProps {
  item: PickerMediaCardItem
  selected?: boolean
  alreadyAdded?: boolean
  disabled?: boolean
  alreadyLabel?: string
  missingLabel?: string
  onToggle: (item: PickerMediaCardItem) => void
  onDoubleClick?: (item: PickerMediaCardItem) => void
}

function MediaPlaceholderIcon({ mediaKind = 'image' }: { mediaKind?: 'image' | 'video' }) {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {mediaKind === 'video' ? (
        <>
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <polygon points="10 9 16 12 10 15 10 9" />
        </>
      ) : (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </>
      )}
    </svg>
  )
}

/**
 * 标准 1:1 媒体微卡（支持图像与视频缩略图、勾选态、来源角标、已添加/缺失徽章、键盘可达与双击快选）
 */
export function PickerCard({
  item,
  selected = false,
  alreadyAdded = false,
  disabled = false,
  alreadyLabel,
  missingLabel,
  onToggle,
  onDoubleClick,
}: PickerCardProps) {
  const isEn = resolveKitLocale() === 'en'
  const resolvedAlreadyLabel = alreadyLabel ?? (isEn ? 'Added' : '已添加')
  const resolvedMissingLabel = missingLabel ?? (isEn ? 'Missing' : '素材缺失')
  const [thumbError, setThumbError] = useState(false)
  const [mediaError, setMediaError] = useState(false)

  useEffect(() => {
    setThumbError(false)
    setMediaError(false)
  }, [item.url, item.thumbUrl])

  const mediaKind = item.mediaKind === 'video' ? 'video' : 'image'
  const showVideoPoster = mediaKind === 'video' && Boolean(item.thumbUrl) && !thumbError
  const showVideoElement = mediaKind === 'video' && !showVideoPoster && Boolean(item.url) && !mediaError
  const showImageElement = mediaKind !== 'video' && Boolean(item.url || item.thumbUrl) && !mediaError
  const isMissing = Boolean(item.missing) || (mediaKind === 'video' ? (!showVideoPoster && !showVideoElement) : !showImageElement)
  const isAlready = Boolean(alreadyAdded || item.alreadyAdded)
  const locked = Boolean(disabled || item.disabled || isAlready)
  const isChecked = selected || isAlready
  const glyph = (item.title || item.id || '?').trim().slice(0, 1).toUpperCase()

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (locked) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onToggle(item)
    }
  }

  return (
    <article
      className="omx-asset-pick-card"
      tabIndex={0}
      role="checkbox"
      aria-checked={isChecked ? 'true' : 'false'}
      aria-disabled={locked ? 'true' : 'false'}
      data-selected={isChecked ? 'true' : 'false'}
      data-already={isAlready ? 'true' : 'false'}
      onClick={() => {
        if (!locked) onToggle(item)
      }}
      onDoubleClick={() => {
        if (!locked && onDoubleClick) onDoubleClick(item)
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="omx-asset-pick-card__thumb">
        <span
          className="omx-asset-pick-card__check"
          data-selected={isChecked ? 'true' : 'false'}
          aria-hidden="true"
        >
          {isChecked ? (
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : null}
        </span>

        {!isMissing ? (
          showVideoPoster ? (
            <img
              src={item.thumbUrl}
              alt=""
              className="omx-asset-pick-card__img"
              loading="lazy"
              onError={() => setThumbError(true)}
            />
          ) : showVideoElement ? (
            <video
              src={item.url}
              className="omx-asset-pick-card__img"
              muted
              playsInline
              preload="metadata"
              onError={() => setMediaError(true)}
            />
          ) : (
            <img
              src={item.url || item.thumbUrl}
              alt=""
              className="omx-asset-pick-card__img"
              loading="lazy"
              onError={() => setMediaError(true)}
            />
          )
        ) : (
          <div className="omx-asset-pick-card__placeholder">
            <MediaPlaceholderIcon mediaKind={mediaKind} />
            <span className="omx-asset-pick-card__glyph">{glyph}</span>
          </div>
        )}

        {mediaKind === 'video' && !isMissing ? (
          <span className="omx-asset-pick-card__kind" aria-hidden="true">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
              <polygon points="8 5 19 12 8 19 8 5" />
            </svg>
          </span>
        ) : null}
        {isMissing ? <span className="omx-asset-pick-card__missing">{resolvedMissingLabel}</span> : null}
        {isAlready ? <span className="omx-asset-pick-card__already">{resolvedAlreadyLabel}</span> : null}
      </div>

      <div className="omx-asset-pick-card__body">
        <div className="omx-asset-pick-card__title" title={item.title || item.id}>
          {item.title || item.id}
        </div>
        {(item.subtitle || item.badgeLabel) ? (
          <div className="omx-asset-pick-card__meta">
            <span className="omx-asset-pick-card__desc" title={item.subtitle || item.badgeLabel}>
              {item.subtitle || item.badgeLabel}
            </span>
          </div>
        ) : null}
      </div>
    </article>
  )
}
