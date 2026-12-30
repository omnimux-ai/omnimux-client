import { Tooltip, TooltipContent, TooltipTrigger } from '@openreel/ui'
import { splitShortcutLabel } from './splitShortcutLabel.js'

export { splitShortcutLabel }

/**
 * Unified collision-safe editor tooltip backed by OpenReel's Radix Tooltip.
 * When `disabled` is true, wraps the child in an interactive span so hover
 * still surfaces why the control is unavailable. When `wrapTrigger` is true,
 * wraps inner menu/popover triggers so TooltipTrigger does not overwrite
 * their `data-state="open"` attribute.
 */
export function ClipTooltip({
  label,
  shortcut,
  side = 'bottom',
  align = 'center',
  disabled = false,
  proOnly = false,
  wrapTrigger = false,
  children,
}) {
  if (!label) return children
  const parsed = splitShortcutLabel(label)
  const title = parsed.title || label
  const effectiveShortcut = shortcut ?? parsed.shortcut
  const proOnlyAttr = proOnly ? 'true' : undefined

  let trigger = children
  if (disabled) {
    trigger = (
      <span
        className="clip-tooltip-disabled-wrap"
        data-disabled="true"
        data-clip-pro-only={proOnlyAttr}
        data-tooltip={label}
      >
        {children}
      </span>
    )
  } else if (wrapTrigger) {
    trigger = (
      <span
        className="clip-tooltip-anchor"
        data-clip-pro-only={proOnlyAttr}
      >
        {children}
      </span>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side={side} align={align} className="clip-tooltip-content">
        <span className="clip-tooltip-label">{title}</span>
        {effectiveShortcut ? <kbd className="clip-tooltip-kbd">{effectiveShortcut}</kbd> : null}
      </TooltipContent>
    </Tooltip>
  )
}
