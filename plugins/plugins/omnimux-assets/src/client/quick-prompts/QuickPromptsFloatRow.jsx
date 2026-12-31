import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from 'dsh-ui-kit'
import { insertPromptIntoComposer } from './insert.js'
import { getGlobalQuickPromptsStore } from './store.js'
import { acquireQuickPromptsStyles } from './styles.js'

/**
 * Single-row floating pinned prompt chips mounted at the top of
 * `conversation.input.dock` (order -10), above task, goal, queue, and other dock bars.
 */
export function QuickPromptsFloatRow(props) {
  const { inputActions, store: storeProp, t } = props || {}
  const store = storeProp ?? getGlobalQuickPromptsStore()
  const rowRef = useRef(null)
  const flashTimersRef = useRef(new Map())
  const [flashedId, setFlashedId] = useState('')

  const subscribe = useCallback((listener) => store.subscribe(listener), [store])
  const getSnapshot = useCallback(() => store.getSnapshot(), [store])
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => acquireQuickPromptsStyles(), [])
  useEffect(() => {
    store.ensureLoaded()
  }, [store])
  useEffect(() => () => {
    for (const timer of flashTimersRef.current.values()) clearTimeout(timer)
    flashTimersRef.current.clear()
  }, [])

  const pinned = state.items.filter((item) => item.pinned)
  if (!state.loaded || state.ui?.collapsed || pinned.length === 0) {
    return null
  }

  const label = typeof t === 'function' ? t('quickPrompts.floatLabel') : '常用提示词'

  const handleChipClick = (item, event) => {
    event?.preventDefault?.()
    event?.stopPropagation?.()
    const ok = insertPromptIntoComposer(item.content, {
      inputActions,
      anchorEl: rowRef.current,
    })
    if (!ok) return
    setFlashedId(item.id)
    const prev = flashTimersRef.current.get(item.id)
    if (prev) clearTimeout(prev)
    const timer = setTimeout(() => {
      setFlashedId((cur) => (cur === item.id ? '' : cur))
      flashTimersRef.current.delete(item.id)
    }, 350)
    flashTimersRef.current.set(item.id, timer)
  }

  return (
    <div
      ref={rowRef}
      className="omx-qp-float-row"
      data-omx-qp-float-row="true"
      role="group"
      aria-label={label}
    >
      {pinned.map((item) => (
        <Button
          key={item.id}
          variant="ghost"
          size="xs"
          className="omx-qp-chip"
          data-flash={flashedId === item.id ? 'true' : 'false'}
          title={item.content}
          onMouseDown={(event) => {
            event.preventDefault()
          }}
          onClick={(event) => {
            handleChipClick(item, event)
          }}
        >
          {item.title}
        </Button>
      ))}
    </div>
  )
}
