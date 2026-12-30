import { Button } from 'dsh-ui-kit'
import { useClipT } from '../i18n/index.js'
import { ClipTooltip } from '../theme/ClipTooltip.jsx'
import { setClipUiMode, useClipUiMode } from './uiModeStore.js'

export function ClipModeToggle() {
  const t = useClipT()
  const { mode } = useClipUiMode()
  const simpleTip = t('Simple mode')
  const proTip = t('Pro mode')

  return (
    <div
      className="clip-ui-mode-toggle"
      role="group"
      aria-label={t('Editor mode')}
      data-testid="clip-ui-mode-toggle"
    >
      <ClipTooltip label={simpleTip} side="bottom">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          staticScale
          data-clip-mode-option="simple"
          data-tooltip={simpleTip}
          aria-pressed={mode === 'simple'}
          onClick={() => setClipUiMode('simple')}
        >
          {t('Simple')}
        </Button>
      </ClipTooltip>
      <ClipTooltip label={proTip} side="bottom">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          staticScale
          data-clip-mode-option="pro"
          data-tooltip={proTip}
          aria-pressed={mode === 'pro'}
          onClick={() => setClipUiMode('pro')}
        >
          {t('Pro')}
        </Button>
      </ClipTooltip>
    </div>
  )
}
