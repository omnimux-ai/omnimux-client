/**
 * Safe prompt insertion into the active session composer.
 * Prefers official DSH `inputActions.captureInsertion()` / `insertText()`,
 * falling back to session-scoped `[data-composer-card]` DOM insertion when
 * the host action bridge is absent.
 */

const EDITOR_SELECTOR = '[contenteditable="true"][role="textbox"], [contenteditable="true"], textarea'

export function resolveSessionComposerCard(anchorEl) {
  const doc = anchorEl?.ownerDocument || (typeof document !== 'undefined' ? document : null)
  if (!doc) return null
  if (anchorEl && typeof anchorEl.closest === 'function') {
    const seat = anchorEl.closest('[data-composer-seat], [data-phase]')
    const card = seat ? seat.querySelector('[data-composer-card]') : anchorEl.closest('[data-composer-card]')
    if (card) return card
    if (seat) return null
  }
  const cards = doc.querySelectorAll('[data-composer-card]')
  return cards.length === 1 ? cards[0] : null
}

export function findSessionEditor(anchorEl) {
  const card = resolveSessionComposerCard(anchorEl)
  if (!card || typeof card.querySelector !== 'function') return null
  return card.querySelector(EDITOR_SELECTOR)
}

export function focusComposerEditor(anchorEl) {
  const editor = findSessionEditor(anchorEl)
  if (!editor || typeof editor.focus !== 'function') return false
  try {
    editor.focus({ preventScroll: true })
  } catch {
    editor.focus()
  }
  return true
}

/**
 * Insert text at the active caret inside the target session composer.
 * @param {string} text
 * @param {{ inputActions?: { captureInsertion?: () => any, insertText?: (t: string, s: any) => boolean }, span?: any, anchorEl?: Element | null }} [opts]
 * @returns {boolean}
 */
export function insertPromptIntoComposer(text, opts = {}) {
  const content = String(text ?? '')
  if (!content) return false
  const { inputActions, span, anchorEl } = opts

  // 1. Official DSH Lexical insertion channel
  if (inputActions && typeof inputActions.insertText === 'function') {
    if (span !== null && span !== undefined) {
      if (inputActions.insertText(content, span)) {
        focusComposerEditor(anchorEl)
        return true
      }
    }
    if (typeof inputActions.captureInsertion === 'function') {
      const freshSpan = inputActions.captureInsertion()
      if (freshSpan && inputActions.insertText(content, freshSpan)) {
        focusComposerEditor(anchorEl)
        return true
      }
    }
  }

  // 2. Fallback strictly scoped to the current session's composer card
  const editor = findSessionEditor(anchorEl)
  if (!editor) return false
  try {
    editor.focus({ preventScroll: true })
  } catch {
    editor.focus()
  }

  if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
    const start = typeof editor.selectionStart === 'number' ? editor.selectionStart : editor.value.length
    const end = typeof editor.selectionEnd === 'number' ? editor.selectionEnd : editor.value.length
    const nextValue = editor.value.slice(0, start) + content + editor.value.slice(end)
    const proto = Object.getPrototypeOf(editor)
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined
    if (setter) setter.call(editor, nextValue)
    else editor.value = nextValue
    if (typeof editor.setSelectionRange === 'function') {
      const caret = start + content.length
      editor.setSelectionRange(caret, caret)
    }
    const EventCtor = typeof InputEvent === 'function' ? InputEvent : Event
    editor.dispatchEvent(new EventCtor('input', { bubbles: true }))
    return true
  }

  const doc = editor.ownerDocument || document
  const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
  const sel = win?.getSelection?.()
  if (sel) {
    const inside = sel.rangeCount > 0 && editor.contains(sel.anchorNode)
    if (!inside && typeof doc.createRange === 'function') {
      const range = doc.createRange()
      range.selectNodeContents(editor)
      range.collapse(false)
      sel.removeAllRanges()
      sel.addRange(range)
    }
  }

  let inserted = false
  if (typeof doc.execCommand === 'function') {
    try {
      inserted = Boolean(doc.execCommand('insertText', false, content))
    } catch {
      inserted = false
    }
  }
  if (!inserted && typeof InputEvent === 'function') {
    editor.dispatchEvent(new InputEvent('beforeinput', {
      inputType: 'insertText',
      data: content,
      bubbles: true,
      cancelable: true,
    }))
    editor.dispatchEvent(new InputEvent('input', {
      inputType: 'insertText',
      data: content,
      bubbles: true,
    }))
    inserted = true
  }
  return inserted
}
