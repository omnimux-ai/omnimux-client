import type { KeyboardEventHandler } from 'react'
import { resolveKitLocale } from '../internal/locale.ts'

export interface PickerSearchInputProps {
  value: string
  onChange: (val: string) => void
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>
  placeholder?: string
  ariaLabel?: string
  clearAriaLabel?: string
  className?: string
  inputClassName?: string
  iconClassName?: string
  clearClassName?: string
}

/**
 * 紧凑搜索框（带图标与一键清空）
 */
export function PickerSearchInput({
  value,
  onChange,
  onKeyDown,
  placeholder,
  ariaLabel,
  clearAriaLabel,
  className = 'omx-picker-search-wrap',
  inputClassName = 'omx-picker-search-input',
  iconClassName = 'omx-picker-search-icon',
  clearClassName = 'omx-picker-search-clear',
}: PickerSearchInputProps) {
  const isEn = resolveKitLocale() === 'en'
  const resolvedPlaceholder = placeholder ?? (isEn ? 'Search…' : '搜索…')
  const resolvedAriaLabel = ariaLabel ?? (isEn ? 'Search' : '搜索')
  const resolvedClearAriaLabel = clearAriaLabel ?? (isEn ? 'Clear' : '清空')
  return (
    <div className={className}>
      <span className={iconClassName} aria-hidden="true">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      </span>
      <input
        type="text"
        className={inputClassName}
        placeholder={resolvedPlaceholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label={resolvedAriaLabel}
      />
      {value ? (
        <button /* exempt-ui01: 搜索清空按钮 */
          type="button"
          className={clearClassName}
          onClick={() => onChange('')}
          aria-label={resolvedClearAriaLabel}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      ) : null}
    </div>
  )
}
