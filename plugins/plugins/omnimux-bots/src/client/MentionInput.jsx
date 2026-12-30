import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, ComposerCard, createPortalSafe } from 'dsh-ui-kit'
import { BotAvatar } from './avatar-art.jsx'
import { containsNode, isImeComposing } from './a11y-helpers.js'

const ADDRESS_BEFORE_RE = /[a-z0-9_./]/i
const COMPOSER_TEXT_MIN_HEIGHT_PX = 36
const COMPOSER_TEXT_MAX_HEIGHT_PX = 336

function findActiveMention(value, cursorPos, members = [], allLabel = '所有人') {
  if (typeof value !== 'string' || typeof cursorPos !== 'number' || cursorPos <= 0) return null
  const before = value.slice(0, cursorPos)
  const atIndex = before.lastIndexOf('@')
  if (atIndex === -1) return null
  if (atIndex > 0 && ADDRESS_BEFORE_RE.test(before[atIndex - 1])) return null
  const query = before.slice(atIndex + 1)
  if (/[\r\n]/.test(query)) return null
  if (query.length > 48) return null
  if (/\s/.test(query)) {
    const folded = query.toLowerCase()
    const matchesWithSpace = [allLabel, ...members.map(m => m?.name).filter(Boolean)]
      .some(name => name.toLowerCase().startsWith(folded))
    if (!matchesWithSpace) return null
  }
  return { start: atIndex, end: cursorPos, query }
}

function computeMentionPopoverPos(anchorEl, popoverEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(320, Math.max(220, vw - 16))
  const rect = anchorEl?.getBoundingClientRect?.() ?? { top: 420, bottom: 480, left: 24, right: 344 }
  const rawLeft = rect.left > 0 ? rect.left : 16
  const left = Math.max(8, Math.min(rawLeft, vw - width - 8))
  const measured = popoverEl?.offsetHeight > 0 ? popoverEl.offsetHeight : 0
  const estHeight = measured > 0 ? Math.min(measured, Math.max(120, vh - 16)) : 220
  const aboveTop = rect.top - estHeight - 8
  const top = aboveTop >= 8 ? aboveTop : Math.max(8, Math.min((rect.bottom > 0 ? rect.bottom : 100) + 8, vh - estHeight - 8))
  return { top, left, width }
}

function syncTextareaHeight(el) {
  if (!el) return
  el.style.height = 'auto'
  const scrollHeight = el.scrollHeight
  if (scrollHeight > 0) {
    const nextHeight = `${Math.max(COMPOSER_TEXT_MIN_HEIGHT_PX, Math.min(scrollHeight, COMPOSER_TEXT_MAX_HEIGHT_PX))}px`
    const nextOverflow = scrollHeight > COMPOSER_TEXT_MAX_HEIGHT_PX ? 'auto' : 'hidden'
    if (el.style.height !== nextHeight) {
      el.style.height = nextHeight
    }
    if (el.style.overflowY !== nextOverflow) {
      el.style.overflowY = nextOverflow
    }
  } else {
    el.style.height = ''
    el.style.overflowY = ''
  }
}

export function MentionInput({
  value,
  onChange,
  onSend,
  onStop,
  members = [],
  recipientName: _recipientName = '',
  disabled = false,
  sending = false,
  stopping = false,
  stopDisabled = false,
  running = false,
  readOnly = false,
  placeholder,
  leadingExtra,
  inputRef,
  t,
}) {
  const inputId = useId()
  const listboxId = useId()
  const cardRef = useRef(null)
  const textareaRef = useRef(null)
  const popoverRef = useRef(null)
  const setTextareaRef = el => {
    textareaRef.current = el
    if (typeof inputRef === 'function') inputRef(el)
    else if (inputRef && typeof inputRef === 'object') inputRef.current = el
  }
  const [cursorPos, setCursorPos] = useState(0)
  const [dismissedAt, setDismissedAt] = useState(null)
  const [highlightIndex, setHighlightIndex] = useState(0)
  const [popoverPos, setPopoverPos] = useState({ top: 320, left: 24, width: 280 })

  const allName = t('mentionAllName')
  const candidates = useMemo(() => {
    const list = [
      { id: '__all__', name: allName, insert: allName, role: t('mentionAllRole'), isAll: true },
      ...members.filter(m => m?.name).map(m => ({
        id: m.id,
        name: m.name,
        insert: m.name,
        role: m.role || '',
        color: m.color || 'green',
        bot: m,
      })),
    ]
    return list
  }, [members, allName, t])

  const detected = useMemo(
    () => findActiveMention(value, cursorPos, members, allName),
    [value, cursorPos, members, allName],
  )
  const activeMention = detected && dismissedAt !== detected.start ? detected : null

  const filteredCandidates = useMemo(() => {
    if (!activeMention) return []
    const q = activeMention.query.trim().toLowerCase()
    if (!q) return candidates
    return candidates.filter(c => (
      c.name.toLowerCase().includes(q)
      || c.role.toLowerCase().includes(q)
    ))
  }, [activeMention, candidates])

  const pickerOpen = Boolean(activeMention && filteredCandidates.length > 0 && !disabled && !readOnly)
  const clampedIndex = filteredCandidates.length > 0
    ? Math.min(Math.max(0, highlightIndex), filteredCandidates.length - 1)
    : 0

  useLayoutEffect(() => {
    syncTextareaHeight(textareaRef.current)
  }, [value])

  useEffect(() => {
    const cardEl = cardRef.current
    const textareaEl = textareaRef.current
    if (!cardEl || !textareaEl || typeof ResizeObserver !== 'function') return undefined
    let lastWidth = -1
    let rafId = null
    const ro = new ResizeObserver(entries => {
      const entry = entries[0]
      const width = Math.round(entry?.contentRect?.width ?? cardEl.getBoundingClientRect?.().width ?? 0)
      if (width <= 0 || width === lastWidth) return
      lastWidth = width
      if (typeof requestAnimationFrame === 'function') {
        if (rafId !== null) cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(() => {
          rafId = null
          syncTextareaHeight(textareaRef.current)
        })
      } else {
        syncTextareaHeight(textareaRef.current)
      }
    })
    ro.observe(cardEl)
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
      }
      ro.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    if (!pickerOpen) return undefined
    const updatePos = () => {
      const next = computeMentionPopoverPos(cardRef.current ?? textareaRef.current, popoverRef.current)
      setPopoverPos(prev => (prev.top === next.top && prev.left === next.left && prev.width === next.width ? prev : next))
    }
    updatePos()
    const onPointerDown = event => {
      const target = event.target
      if (
        containsNode(popoverRef.current, target)
        || containsNode(cardRef.current, target)
        || containsNode(textareaRef.current, target)
      ) {
        return
      }
      if (activeMention) setDismissedAt(activeMention.start)
    }
    window.addEventListener('resize', updatePos)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('resize', updatePos)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [pickerOpen, activeMention, filteredCandidates.length])

  function syncCursorFromEl(el) {
    if (!el) return
    const pos = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length
    setCursorPos(pos)
  }

  function insertMentionCandidate(candidate) {
    if (!candidate) return
    const base = typeof value === 'string' ? value : ''
    const start = activeMention ? activeMention.start : (textareaRef.current?.selectionStart ?? base.length)
    const end = activeMention ? activeMention.end : (textareaRef.current?.selectionEnd ?? base.length)
    const token = `@${candidate.insert} `
    const nextValue = `${base.slice(0, start)}${token}${base.slice(end)}`
    const nextPos = start + token.length
    onChange(nextValue)
    setCursorPos(nextPos)
    setDismissedAt(null)
    setHighlightIndex(0)
    queueMicrotask(() => {
      const el = textareaRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange?.(nextPos, nextPos)
    })
  }

  function handleTriggerMentionButton() {
    if (disabled || readOnly || sending) return
    const el = textareaRef.current
    const base = typeof value === 'string' ? value : ''
    const pos = typeof el?.selectionStart === 'number' ? el.selectionStart : base.length
    const needsSpace = pos > 0 && ADDRESS_BEFORE_RE.test(base[pos - 1])
    const insertText = needsSpace ? ' @' : '@'
    const nextValue = `${base.slice(0, pos)}${insertText}${base.slice(pos)}`
    const nextPos = pos + insertText.length
    onChange(nextValue)
    setDismissedAt(null)
    setHighlightIndex(0)
    setCursorPos(nextPos)
    setPopoverPos(computeMentionPopoverPos(cardRef.current ?? el))
    queueMicrotask(() => {
      if (!textareaRef.current) return
      textareaRef.current.focus()
      textareaRef.current.setSelectionRange?.(nextPos, nextPos)
    })
  }

  function handleSendClick() {
    if (disabled || readOnly || sending || stopping) return
    if (!String(value ?? '').trim()) return
    onSend?.()
  }

  function handleKeyDown(event) {
    if (pickerOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlightIndex((clampedIndex + 1) % filteredCandidates.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlightIndex((clampedIndex - 1 + filteredCandidates.length) % filteredCandidates.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        if (isImeComposing(event)) return
        event.preventDefault()
        insertMentionCandidate(filteredCandidates[clampedIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (activeMention) setDismissedAt(activeMention.start)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !isImeComposing(event)) {
      event.preventDefault()
      handleSendClick()
    }
  }

  const hasDraft = Boolean(String(value ?? '').trim())
  const busyStopping = Boolean(stopping)
  const primaryStops = Boolean(running && !hasDraft && !sending && !busyStopping && !readOnly && !disabled && onStop)
  const primaryMode = (sending || busyStopping) ? 'sending' : (primaryStops ? 'stop' : 'send')
  const primaryLabel = (primaryStops || busyStopping) ? t('stopAll') : t('sendMessage')
  const primaryDisabled = primaryMode === 'sending'
    ? true
    : (primaryStops ? Boolean(disabled || readOnly || stopDisabled) : Boolean(disabled || readOnly || !hasDraft))

  const popoverStyle = {
    '--omnimux-bots-popover-top': `${popoverPos.top}px`,
    '--omnimux-bots-popover-left': `${popoverPos.left}px`,
    '--omnimux-bots-popover-width': `${popoverPos.width}px`,
  }

  return <div className="omx-room-composer">
    <ComposerCard
      cardRef={cardRef}
      toolbarClassName="omx-room-compose-actions"
      onFocusRequest={() => {
        if (!disabled && !readOnly) textareaRef.current?.focus()
      }}
      leadingTools={
        <>
          <Button
            size="sm"
            variant="ghost"
            className="omx-room-mention-trigger"
            disabled={disabled || readOnly || sending}
            onMouseDown={event => event.preventDefault()}
            onClick={handleTriggerMentionButton}
          >
            {t('mentionButton')}
          </Button>
          {leadingExtra}
        </>
      }
      primaryAction={{
        mode: primaryMode,
        label: primaryLabel,
        disabled: primaryDisabled,
        onClick: primaryStops ? () => onStop?.() : handleSendClick,
      }}
    >
      <label className="omx-sr-only" htmlFor={inputId}>{placeholder || t('groupInputPlaceholder')}</label>
      <textarea
        ref={setTextareaRef}
        id={inputId}
        className="omx-room-textarea"
        rows={1}
        value={value}
        disabled={disabled || readOnly}
        placeholder={placeholder || t('groupInputPlaceholder')}
        aria-autocomplete="list"
        aria-expanded={pickerOpen}
        aria-controls={pickerOpen ? listboxId : undefined}
        aria-activedescendant={pickerOpen ? `${listboxId}-opt-${clampedIndex}` : undefined}
        onChange={event => {
          const nextVal = event.target.value
          const nextCursor = typeof event.target.selectionStart === 'number' ? event.target.selectionStart : nextVal.length
          setDismissedAt(null)
          setHighlightIndex(0)
          setCursorPos(nextCursor)
          onChange(nextVal)
        }}
        onClick={event => syncCursorFromEl(event.target)}
        onKeyUp={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Escape') {
            syncCursorFromEl(event.target)
          }
        }}
        onKeyDown={handleKeyDown}
      />
    </ComposerCard>

    {pickerOpen && createPortalSafe(
      <div
        ref={popoverRef}
        id={listboxId}
        className="omx-mention-popover"
        role="listbox"
        aria-label={t('mentionPickerLabel')}
        style={popoverStyle}
      >
        {filteredCandidates.map((candidate, index) => {
          const selected = index === clampedIndex
          return <Button
            key={candidate.id}
            id={`${listboxId}-opt-${index}`}
            size="sm"
            variant="ghost"
            role="option"
            aria-selected={selected}
            className="omx-mention-option"
            data-active={selected || undefined}
            onMouseDown={event => {
              event.preventDefault()
            }}
            onClick={() => insertMentionCandidate(candidate)}
          >
            <span className="omx-mention-option-main">
              {candidate.bot && <BotAvatar bot={candidate.bot} size={16} />}
              <span className="omx-mention-option-name">{`@${candidate.name}`}</span>
              {candidate.role && <span className="omx-bot-caption">{candidate.role}</span>}
            </span>
          </Button>
        })}
      </div>,
      document.body,
    )}
  </div>
}
