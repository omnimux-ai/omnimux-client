import { resolveKitLocale } from '../internal/locale.ts'

export interface PickerFilterPillItem {
  id: string
  label: string
}

export interface PickerFilterPillsProps {
  pills: readonly PickerFilterPillItem[]
  activePill: string
  onPillChange: (id: string) => void
  ariaLabel?: string
  className?: string
  pillClassName?: string
}

/**
 * 筛选胶囊标签组（仅 1 项或为空时不展示伪筛选栏）
 */
export function PickerFilterPills({
  pills,
  activePill,
  onPillChange,
  ariaLabel,
  className = 'omx-picker-filter-pills',
  pillClassName = 'omx-picker-pill',
}: PickerFilterPillsProps) {
  if (!pills || pills.length < 2) return null
  const isEn = resolveKitLocale() === 'en'
  const resolvedAriaLabel = ariaLabel ?? (isEn ? 'Filter by category' : '分类筛选')
  return (
    <div className={className} role="radiogroup" aria-label={resolvedAriaLabel}>
      {pills.map((pill) => {
        const isActive = activePill === pill.id
        return (
          <button /* exempt-ui01: 筛选胶囊按钮 */
            key={pill.id}
            type="button"
            className={pillClassName}
            data-active={isActive ? 'true' : 'false'}
            onClick={() => onPillChange(isActive && pill.id !== 'all' ? 'all' : pill.id)}
            title={pill.label}
          >
            {pill.label}
          </button>
        )
      })}
    </div>
  )
}
