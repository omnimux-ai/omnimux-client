import { useEffect, useState } from 'react'
import { Button, IconButton } from 'dsh-ui-kit'

/**
 * Shared interactive account controls (grid card + table row). Extracted so
 * both views render byte-identical switch / menu semantics and a11y.
 */

/**
 * "Agent usable" toggle. role=switch + aria-checked; the visible label rides
 * next to it, the state-qualified label goes to aria-label.
 * @param {{
 *   t: (key: string) => string,
 *   checked: boolean,
 *   disabled?: boolean,
 *   onToggle: (next: boolean) => void,
 * }} props
 */
export function AgentSwitch({ t, checked, disabled = false, onToggle }) {
  return (
    <IconButton
      variant="ghost"
      size="xs"
      role="switch"
      className="omnimux-accounts-switch"
      aria-checked={String(checked)}
      aria-label={checked ? t('card.agentUsableOn') : t('card.agentUsableOff')}
      title=""
      disabled={disabled}
      onClick={() => { onToggle(!checked) }}
    >
      <span className="omnimux-accounts-switch-knob" />
    </IconButton>
  )
}

/**
 * ⋯ overflow menu. Triggers reauthorize or delegates disconnect confirmation to
 * the section-level ConfirmModal so single and bulk disconnect use one modal.
 * @param {{
 *   t: (key: string) => string,
 *   name: string,
 *   disabled?: boolean,
 *   needsReauth?: boolean,
 *   onInspect?: () => void,
 *   onReauthorize?: () => void,
 *   onDisconnect: () => void,
 * }} props
 */
export function AccountMenu({ t, name: _name, disabled = false, needsReauth = false, onInspect, onReauthorize, onDisconnect }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('[data-omnimux-accounts-popover]') !== null) return
      setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <>
      <IconButton
        variant="ghost"
        size="sm"
        className="omnimux-accounts-more"
        aria-label={t('card.menu')}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          setOpen((current) => !current)
        }}
      >
        ⋯
      </IconButton>
      {open ? (
        <div data-omnimux-accounts-popover="" role="menu" className="omnimux-accounts-popover">
          {typeof onInspect === 'function' ? (
            <Button
              variant="ghost"
              size="sm"
              role="menuitem"
              className="omnimux-accounts-menuitem"
              disabled={disabled}
              onClick={() => {
                setOpen(false)
                onInspect()
              }}
            >
              {t('card.inspect')}
            </Button>
          ) : null}
          {needsReauth && typeof onReauthorize === 'function' ? (
            <Button
              variant="ghost"
              size="sm"
              role="menuitem"
              className="omnimux-accounts-menuitem"
              disabled={disabled}
              onClick={() => {
                setOpen(false)
                onReauthorize()
              }}
            >
              {t('action.reauthorize')}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            role="menuitem"
            className="omnimux-accounts-menuitem omnimux-accounts-menuitem--danger"
            disabled={disabled}
            onClick={() => {
              setOpen(false)
              onDisconnect()
            }}
          >
            {t('disconnect')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
