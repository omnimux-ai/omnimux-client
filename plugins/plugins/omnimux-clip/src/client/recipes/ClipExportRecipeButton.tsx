import type { CSSProperties } from 'react'
import { BookmarkPlus } from 'lucide-react'
import { Button } from 'dsh-ui-kit'
import { useClipT } from '../i18n/index.js'
import { ClipTooltip } from '../theme/ClipTooltip.jsx'

export function ClipExportRecipeButton({
  disabled,
  compact = false,
  onOpen,
}: {
  disabled?: boolean
  compact?: boolean
  style?: CSSProperties
  onOpen: () => void
}) {
  const t = useClipT()
  const label = t('Save as recipe')
  const title = disabled ? t('Add clips before saving as a recipe') : label

  return (
    <ClipTooltip label={title} side="bottom" disabled={Boolean(disabled)}>
      <Button
        type="button"
        variant="secondary"
        className={compact ? 'omnimux-clip-export-recipe omnimux-clip-export-recipe-compact' : 'omnimux-clip-export-recipe'}
        aria-label={label}
        data-tooltip={title}
        disabled={disabled}
        onClick={onOpen}
      >
        <span className="omnimux-clip-export-recipe-content">
          <BookmarkPlus size={15} aria-hidden="true" />
          {!compact && <span className="omnimux-clip-export-recipe-label">{label}</span>}
        </span>
      </Button>
    </ClipTooltip>
  )
}
