import { IconSparkleMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import { Button } from 'dsh-ui-kit'
import { useClipT } from '../i18n/index.js'
import { ClipTooltip } from '../theme/ClipTooltip.jsx'
import { useClipEditorActions } from './EditorSeat.jsx'

export function ClipAiEditButton() {
  const label = useClipT()('AI Edit')
  const { compose, canCompose } = useClipEditorActions()
  if (!compose) return null
  return (
    <ClipTooltip label={label} side="bottom" disabled={!canCompose}>
      <Button
        variant="secondary"
        className="omnimux-clip-ai-edit"
        aria-label={label}
        data-tooltip={label}
        disabled={!canCompose}
        leadingIcon={<IconSparkleMedium size={16} aria-hidden="true" />}
        onClick={compose}
      >
        <span className="omnimux-clip-ai-edit-label">{label}</span>
      </Button>
    </ClipTooltip>
  )
}
