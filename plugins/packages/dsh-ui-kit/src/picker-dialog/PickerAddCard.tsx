import { useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import { resolveKitLocale } from '../internal/locale.ts'

export interface PickerAddCardProps {
  label?: string
  desc?: string
  ariaLabel?: string
  disabled?: boolean
  onClick?: () => void
  onDropFiles?: (files: File[]) => void
  className?: string
}

/**
 * 网格首位虚线上传卡（1:1 方形虚线缩略图 + 居中加号 + 标题/副标题，支持点击与拖拽文件）
 */
export function PickerAddCard({
  label,
  desc,
  ariaLabel,
  disabled = false,
  onClick,
  onDropFiles,
  className = '',
}: PickerAddCardProps) {
  const isEn = resolveKitLocale() === 'en'
  const resolvedLabel = label ?? (isEn ? 'Local upload' : '本地上传')
  const resolvedDesc = desc ?? (isEn ? 'Click or drop file' : '点击或拖拽文件')
  const [dragOver, setDragOver] = useState(false)

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    if (disabled || !onDropFiles) return
    event.preventDefault()
    event.stopPropagation()
    if (!dragOver) setDragOver(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!dragOver) return
    event.stopPropagation()
    setDragOver(false)
  }

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    if (disabled || !onDropFiles) return
    event.preventDefault()
    event.stopPropagation()
    setDragOver(false)
    const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : []
    if (files.length > 0) onDropFiles(files)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (disabled) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onClick?.()
    }
  }

  return (
    <article
      className={`omx-asset-pick-card omx-asset-pick-card--add ${className}`.trim()}
      tabIndex={disabled ? -1 : 0}
      role="button"
      aria-label={ariaLabel || resolvedLabel}
      aria-disabled={disabled ? 'true' : 'false'}
      data-drag-over={dragOver ? 'true' : 'false'}
      onClick={() => {
        if (!disabled) onClick?.()
      }}
      onKeyDown={handleKeyDown}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="omx-asset-pick-card__thumb omx-asset-pick-card__thumb--add">
        <div className="omx-asset-pick-card__add-icon">
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
        </div>
      </div>
      <div className="omx-asset-pick-card__body">
        <div className="omx-asset-pick-card__title">{resolvedLabel}</div>
        {resolvedDesc ? (
          <div className="omx-asset-pick-card__meta">
            <span className="omx-asset-pick-card__desc">{resolvedDesc}</span>
          </div>
        ) : null}
      </div>
    </article>
  )
}
