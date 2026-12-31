import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { IconButton } from 'dsh-ui-kit'
import { PromptBubbleIcon } from './icons.jsx'
import { focusComposerEditor } from './insert.js'
import { QuickPromptsPopover } from './QuickPromptsPopover.jsx'
import { getGlobalQuickPromptsStore } from './store.js'
import { acquireQuickPromptsStyles } from './styles.js'

/**
 * Compact 28x28 circular trigger button mounted on `conversation.input.right`.
 * Clicking or pressing Alt+P (Option+P on macOS) opens the portaled Quick Prompts popover.
 */
export function QuickPromptsTrigger(props) {
  const { sessionId, inputActions, store: storeProp, t } = props || {}
  const store = storeProp ?? getGlobalQuickPromptsStore()
  const triggerRef = useRef(null)
  const sessionKey = sessionId || '__default__'

  const subscribe = useCallback((listener) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const isOpen = state.openSessionId === sessionKey

  useEffect(() => acquireQuickPromptsStyles(), [])
  useEffect(() => {
    store.ensureLoaded()
  }, [store])

  const captureCurrentSpan = useCallback(() => {
    if (inputActions && typeof inputActions.captureInsertion === 'function') {
      try {
        return inputActions.captureInsertion()
      } catch {
        return null
      }
    }
    return null
  }, [inputActions])

  const handleToggle = useCallback(() => {
    if (isOpen) {
      store.closePopover()
      focusComposerEditor(triggerRef.current)
      return
    }
    const span = captureCurrentSpan()
    store.openForSession(sessionKey, span)
  }, [captureCurrentSpan, isOpen, sessionKey, store])

  const handleClose = useCallback(({ focusEditor = false } = {}) => {
    store.closePopover()
    if (focusEditor) focusComposerEditor(triggerRef.current)
  }, [store])

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const onKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) return
      const isAltP = event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
        && (event.code === 'KeyP' || String(event.key || '').toLowerCase() === 'p')
      if (!isAltP) return
      const btn = triggerRef.current
      if (!btn || !btn.isConnected) return
      if (typeof btn.getClientRects === 'function' && btn.getClientRects().length === 0) return
      event.preventDefault()
      event.stopImmediatePropagation()
      handleToggle()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [handleToggle])

  const label = typeof t === 'function' ? t('quickPrompts.triggerLabel') : '常用提示词 (Alt+P)'

  return (
    <>
      <IconButton
        ref={triggerRef}
        variant="ghost"
        size="xs"
        className="omx-qp-trigger-btn"
        data-omx-qp-trigger="true"
        data-active={isOpen ? 'true' : 'false'}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={label}
        onMouseDown={(event) => {
          event.preventDefault()
        }}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          handleToggle()
        }}
      >
        <PromptBubbleIcon size={16} />
      </IconButton>
      <QuickPromptsPopover
        open={isOpen}
        state={state}
        store={store}
        inputActions={inputActions}
        captureSpan={state.captureSpan}
        triggerRef={triggerRef}
        onClose={handleClose}
        t={t}
      />
    </>
  )
}
