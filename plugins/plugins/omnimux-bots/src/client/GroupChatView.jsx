import { Fragment, createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Badge, Button, EmptyState, IconButton, createPortalSafe } from 'dsh-ui-kit'
import {
  IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular,
  IconCopyOutlineRegular, IconPaperclipOutlineRegular, IconSlidersTwoOutlineRegular,
  IconStopFillRegular, IconUsersOutlineRegular,
  MarkdownText, UserMessageBubble,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { mentionSpans, speakerOf } from '../vendor/mentions.js'
import { containsNode, focusFirstFocusable, isImeComposing, trapDialogFocus } from './a11y-helpers.js'
import { ApprovalRejectEditor } from './AttentionInbox.jsx'
import { BotAvatar } from './avatar-art.jsx'
import { errorKey } from './commands.jsx'
import { GroupDrawer } from './GroupDrawer.jsx'
import { applyLeadingReplyTarget, GroupReplyPicker } from './GroupReplyPicker.jsx'
import { MentionInput } from './MentionInput.jsx'
import { triggerRoomReply } from './RoomMentionTrigger.jsx'
import {
  activeSpeakersForRoom,
  EMPTY_ROOM_COMPOSER,
  approvalsForRoom,
  delegationsForRoom,
  pausedWorksForRoom,
  resolveApprovalReason,
  roomForComposerSession,
} from './store.js'
import { formatRelativeAge, PausedWorkHeading, pauseReasonLabelKey } from './TaskHeaderBar.jsx'

const EMPTY_SUB = () => () => {}
const MESSAGE_GROUP_WINDOW_MS = 180_000
const JUMP_LATEST_THRESHOLD_PX = 160
const MAX_HEADER_CLUSTER_AVATARS = 3

function isReactComponent(value) {
  return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value)
}

export const RoomTranscriptContext = createContext({ scrollContent: null, isEmpty: false })

export function RoomTranscriptViews() {
  const { scrollContent, isEmpty } = useContext(RoomTranscriptContext)
  return <div className="omx-room-scroll-inner" data-empty={isEmpty ? 'true' : undefined}>{scrollContent}</div>
}

const ROOM_CONVERSATION_FACTORY_OPTIONS = Object.freeze({
  slots: { views: RoomTranscriptViews },
})

export function RoomConversationHost({ renderFactorySlot, openWorkspace }) {
  const hostProps = useMemo(() => ({
    variant: 'embedded',
    phase: 'active',
    hero: false,
    ...(openWorkspace ? { onWorkspaceSelected: openWorkspace } : {}),
  }), [openWorkspace])
  if (typeof renderFactorySlot !== 'function') return null
  return renderFactorySlot('conversation.content', hostProps, ROOM_CONVERSATION_FACTORY_OPTIONS)
}

function RoomSendRecovery({ failure, t, readOnly, busy, onRetry, onDismiss }) {
  const code = failure.code
  let messageKey
  if (code === 'network' || code === 'unknown-delivery' || code === 'timeout') {
    messageKey = 'roomSendUnconfirmed'
  } else if (code === 'unavailable' || code === 'internal') {
    messageKey = 'roomSendIncomplete'
  } else {
    messageKey = errorKey(code)
  }
  return <div className="omx-room-send-recovery">
    <div role="alert" className="omx-room-send-recovery-copy">
      <p className="omx-task-error">{t(messageKey)}</p>
      {failure.text && <p title={failure.text}>{failure.text}</p>}
    </div>
    <div className="omx-room-send-recovery-actions">
      {onDismiss && <Button size="xs" variant="ghost" onClick={onDismiss} disabled={busy}>{t('roomSendDismiss')}</Button>}
      <Button size="xs" variant="outline" onClick={onRetry} disabled={readOnly || busy} loading={busy}>
        {t('roomSendRetry')}
      </Button>
    </div>
  </div>
}

function RoomCopyButton({ text, t }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef(null)
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current) }, [])
  const label = copied ? t('copied') : t('copy')

  async function handleCopy() {
    const value = String(text ?? '')
    if (!value) return
    try {
      if (typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(value)
      }
      setCopied(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => { setCopied(false) }, 1500)
    } catch {
      // Clipboard writes may be unavailable in restricted sandboxes.
    }
  }

  return (
    <IconButton
      size="xs"
      variant="ghost"
      className="omx-room-copy-btn"
      data-copied={copied ? 'true' : undefined}
      aria-label={label}
      title={label}
      onClick={() => void handleCopy()}
    >
      {copied ? <IconCheckOutlineRegular size={14} aria-hidden="true" /> : <IconCopyOutlineRegular size={14} aria-hidden="true" />}
    </IconButton>
  )
}

function renderRoomFiles(files, filesLabel) {
  if (!Array.isArray(files) || files.length === 0) return null
  return (
    <ul className="omx-room-msg-files" aria-label={filesLabel}>
      {files.map((file, fileIdx) => (
        <li
          key={file?.attachmentId || `${file?.name || 'file'}-${fileIdx}`}
          className="omx-room-msg-file-chip"
          data-kind={file?.kind || 'file'}
        >
          <IconPaperclipOutlineRegular size={12} aria-hidden="true" />
          <span className="omx-room-msg-file-name">{file?.name || filesLabel}</span>
        </li>
      ))}
    </ul>
  )
}

function useResolvedSnapshot(useBots, botsClient) {
  const subscribed = useSyncExternalStore(
    botsClient?.subscribe ?? EMPTY_SUB,
    botsClient?.getSnapshot ?? (() => undefined),
  )
  return typeof useBots === 'function' ? useBots(s => s) : subscribed
}

function mergeRows(existing = [], incoming = []) {
  const byKey = new Map()
  let fallbackIndex = 0
  for (const row of existing) {
    if (!row) continue
    const key = Number.isInteger(row.seq) ? `seq:${row.seq}` : `raw:${fallbackIndex++}`
    byKey.set(key, row)
  }
  for (const row of incoming) {
    if (!row) continue
    const key = Number.isInteger(row.seq) ? `seq:${row.seq}` : `raw:${fallbackIndex++}`
    byKey.set(key, row)
  }
  return [...byKey.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
}

function formatTime(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function localDayKey(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return ''
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function formatDayLabel(ts, t) {
  const key = localDayKey(ts)
  if (!key) return ''
  const todayKey = localDayKey(Date.now())
  if (key === todayKey) return t('roomDateToday')
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  if (key === localDayKey(yesterday.getTime())) return t('roomDateYesterday')
  return key
}

function resolveRoomRowError(err, t) {
  if (!err) return ''
  if (typeof err === 'string') return t(errorKey(err)) === t('failedAction') ? err : t(errorKey(err))
  if (typeof err?.code === 'string') {
    const mapped = t(errorKey(err.code, err.details))
    if (mapped === t('failedAction') && typeof err?.message === 'string' && err.message.trim()) {
      return err.message.trim()
    }
    return mapped
  }
  if (typeof err?.message === 'string' && err.message.trim()) return err.message.trim()
  return t('failedAction')
}

function isPassedRow(item) {
  if (!item) return false
  const itemFailed = item.kind === 'failed' || Boolean(item.error)
  if (itemFailed) return false
  return Boolean(item.passed || item.kind === 'passed' || item.text === '[PASS]')
}

function isUnaskedOwnerRow(rows, idx, activeSpeakersCount) {
  const row = rows[idx]
  if (!row || row.from !== 'user') return false
  if (row.kind === 'failed' || Boolean(row.error)) return false
  if (!row.route || typeof row.route !== 'object') return false
  const routeUnasked = row.route.kind === 'visible'
    || row.route.kind === 'note'
    || (row.route.kind === 'invite' && Array.isArray(row.route.to) && row.route.to.length === 0)
  if (!routeUnasked) return false
  let hasLaterUser = false
  for (let i = idx + 1; i < rows.length; i += 1) {
    const next = rows[i]
    if (!next) continue
    if (next.from === 'user') {
      hasLaterUser = true
      break
    }
    if (next.from !== 'system' && next.kind !== 'notice') return false
  }
  if (!hasLaterUser && activeSpeakersCount > 0) return false
  return true
}

const SKIP_MENTION_TAGS = new Set([
  'CODE', 'PRE', 'A', 'KBD', 'MARK', 'SCRIPT', 'STYLE', 'BUTTON',
  'SVG', 'MATH', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SAMP', 'VAR', 'NOSCRIPT',
])

function collectDecoratableTextNodes(root, out) {
  if (!root || !root.childNodes) return
  for (const child of root.childNodes) {
    if (child.nodeType === 3) {
      if (child.nodeValue && child.nodeValue.includes('@')) out.push(child)
    } else if (child.nodeType === 1) {
      const tag = String(child.tagName ?? '').toUpperCase()
      if (!SKIP_MENTION_TAGS.has(tag)) collectDecoratableTextNodes(child, out)
    }
  }
}

function RoomMarkdownWithMentions({ text, memberBots, labels, isZeroEcho, zeroEchoHint }) {
  const containerRef = useRef(null)
  const memberNamesKey = JSON.stringify(memberBots.map(b => [b.id, b.name]))
  const zeroEchoTitle = isZeroEcho ? (zeroEchoHint || '') : ''
  const labelsKey = JSON.stringify([labels?.code?.copyLabel ?? '', labels?.code?.copiedLabel ?? '', labels?.footnotes ?? ''])
  const wrapperKey = `${String(text ?? '')}\0${memberNamesKey}\0${isZeroEcho ? '1' : '0'}\0${zeroEchoTitle}\0${labelsKey}`
  useLayoutEffect(() => {
    const root = containerRef.current
    if (!root || memberBots.length === 0) return undefined
    const textNodes = []
    collectDecoratableTextNodes(root, textNodes)
    const doc = root.ownerDocument ?? document
    const replacements = []
    for (const node of textNodes) {
      const source = node.nodeValue ?? ''
      const spans = mentionSpans(source, memberBots)
      const parent = node.parentNode
      if (spans.length === 0 || !parent) continue
      const frag = doc.createDocumentFragment()
      let cursor = 0
      for (const span of spans) {
        if (span.start > cursor) {
          frag.appendChild(doc.createTextNode(source.slice(cursor, span.start)))
        }
        const mark = doc.createElement('mark')
        mark.className = 'omx-room-mention'
        if (isZeroEcho) {
          mark.setAttribute('data-zero-echo', 'true')
          if (zeroEchoTitle) mark.setAttribute('title', zeroEchoTitle)
        }
        mark.textContent = source.slice(span.start, span.end)
        frag.appendChild(mark)
        cursor = span.end
      }
      if (cursor < source.length) {
        frag.appendChild(doc.createTextNode(source.slice(cursor)))
      }
      const inserted = [...frag.childNodes]
      if (inserted.length === 0) continue
      parent.replaceChild(frag, node)
      replacements.push({ parent, original: node, inserted })
    }
    return () => {
      for (let i = replacements.length - 1; i >= 0; i -= 1) {
        const { parent, original, inserted } = replacements[i]
        const first = inserted.find(n => n.parentNode === parent)
        if (first) parent.insertBefore(original, first)
        for (const added of inserted) {
          if (added.parentNode === parent) parent.removeChild(added)
        }
      }
    }
  }, [wrapperKey])
  return (
    <div key={wrapperKey} ref={containerRef} className="omx-room-md-native">
      <MarkdownText text={String(text ?? '')} labels={labels} />
    </div>
  )
}

function CollapsiblePassGroup({ entries, t }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <li className="omx-room-event-group" data-room-event="pass-group">
      <Button
        size="xs"
        variant="ghost"
        staticScale
        aria-expanded={expanded}
        leadingIcon={expanded ? <IconChevronDownOutlineRegular size={12} aria-hidden="true" /> : <IconChevronRightOutlineRegular size={12} aria-hidden="true" />}
        onClick={() => setExpanded(prev => !prev)}
      >
        {t('roomPassGroupSummary', { count: entries.length })}
      </Button>
      {expanded && (
        <ol className="omx-room-event-group-list">
          {entries.map(item => (
            <li
              key={item.key}
              className="omx-room-event"
              data-room-event="pass"
              data-role={item.role}
              data-seq={item.seq}
            >
              {item.memberObj && <BotAvatar bot={item.memberObj} size={14} />}
              <span className="omx-room-event-text">{t('roomEventPassed', { name: item.senderLabel })}</span>
              {item.timeStr && <time className="omx-room-msg-time">{item.timeStr}</time>}
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}

function isSafeLinkUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  return /^https?:\/\/\S+$/i.test(trimmed)
}

function renderTextWithMentions(text, members, keyPrefix, zeroEchoHint) {
  const value = String(text ?? '')
  if (!value) return null
  const spans = mentionSpans(value, members)
  if (spans.length === 0) return value
  const nodes = []
  let cursor = 0
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]
    if (span.start > cursor) {
      nodes.push(<Fragment key={`${keyPrefix}-t-${i}`}>{value.slice(cursor, span.start)}</Fragment>)
    }
    nodes.push(
      <mark
        key={`${keyPrefix}-m-${i}`}
        className="omx-room-mention"
        data-zero-echo={zeroEchoHint ? 'true' : undefined}
        title={zeroEchoHint || undefined}
      >
        {value.slice(span.start, span.end)}
      </mark>,
    )
    cursor = span.end
  }
  if (cursor < value.length) {
    nodes.push(<Fragment key={`${keyPrefix}-tail`}>{value.slice(cursor)}</Fragment>)
  }
  return nodes
}

const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(([^)\s]+)\))/g

function renderInlineMarkdown(text, members, keyPrefix, zeroEchoHint) {
  const source = String(text ?? '')
  if (!source) return null
  const out = []
  let lastIndex = 0
  let tokenIdx = 0
  INLINE_TOKEN_RE.lastIndex = 0
  let match
  while ((match = INLINE_TOKEN_RE.exec(source)) !== null) {
    if (match.index > lastIndex) {
      out.push(
        <Fragment key={`${keyPrefix}-p-${tokenIdx}`}>
          {renderTextWithMentions(source.slice(lastIndex, match.index), members, `${keyPrefix}-pm-${tokenIdx}`, zeroEchoHint)}
        </Fragment>,
      )
    }
    const token = match[0]
    if (token.startsWith('`') && token.endsWith('`')) {
      out.push(<code key={`${keyPrefix}-c-${tokenIdx}`} className="omx-room-inline-code">{token.slice(1, -1)}</code>)
    } else if (token.startsWith('**') && token.endsWith('**')) {
      out.push(
        <strong key={`${keyPrefix}-b-${tokenIdx}`}>
          {renderTextWithMentions(token.slice(2, -2), members, `${keyPrefix}-bm-${tokenIdx}`, zeroEchoHint)}
        </strong>,
      )
    } else if (token.startsWith('*') && token.endsWith('*')) {
      out.push(
        <em key={`${keyPrefix}-i-${tokenIdx}`}>
          {renderTextWithMentions(token.slice(1, -1), members, `${keyPrefix}-im-${tokenIdx}`, zeroEchoHint)}
        </em>,
      )
    } else if (token.startsWith('[')) {
      const split = token.indexOf('](')
      const label = split > 1 ? token.slice(1, split) : token
      const href = match[2] ?? ''
      if (isSafeLinkUrl(href)) {
        out.push(
          <a key={`${keyPrefix}-a-${tokenIdx}`} href={href} target="_blank" rel="noopener noreferrer" className="omx-room-link">
            {label}
          </a>,
        )
      } else {
        out.push(<Fragment key={`${keyPrefix}-u-${tokenIdx}`}>{token}</Fragment>)
      }
    }
    lastIndex = match.index + token.length
    tokenIdx += 1
  }
  if (lastIndex < source.length) {
    out.push(
      <Fragment key={`${keyPrefix}-rest`}>
        {renderTextWithMentions(source.slice(lastIndex), members, `${keyPrefix}-rm`, zeroEchoHint)}
      </Fragment>,
    )
  }
  return out
}

export function renderSafeMarkdown(text, members = [], options = {}) {
  const zeroEchoHint = typeof options?.zeroEchoHint === 'string' && options.zeroEchoHint ? options.zeroEchoHint : ''
  const source = String(text ?? '')
  if (!source) return null
  const lines = source.split(/\r?\n/)
  const blocks = []
  let i = 0
  let keyCounter = 0

  while (i < lines.length) {
    const line = lines[i]
    if (line.trimStart().startsWith('```')) {
      const codeLines = []
      i += 1
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        <pre key={`blk-${keyCounter++}`} className="omx-room-code">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    if (line.trim() === '') {
      i += 1
      continue
    }

    const heading = /^(#{1,3})\s+(.+)$/.exec(line.trim())
    if (heading) {
      const level = heading[1].length
      const content = renderInlineMarkdown(heading[2], members, `h-${keyCounter}`, zeroEchoHint)
      if (level === 1) blocks.push(<h3 key={`blk-${keyCounter++}`} className="omx-room-md-h">{content}</h3>)
      else if (level === 2) blocks.push(<h4 key={`blk-${keyCounter++}`} className="omx-room-md-h">{content}</h4>)
      else blocks.push(<h5 key={`blk-${keyCounter++}`} className="omx-room-md-h">{content}</h5>)
      i += 1
      continue
    }

    if (line.trimStart().startsWith('> ')) {
      const quoteLines = []
      while (i < lines.length && lines[i].trimStart().startsWith('> ')) {
        quoteLines.push(lines[i].trimStart().slice(2))
        i += 1
      }
      blocks.push(
        <blockquote key={`blk-${keyCounter++}`} className="omx-room-quote">
          {renderInlineMarkdown(quoteLines.join(' '), members, `q-${keyCounter}`, zeroEchoHint)}
        </blockquote>,
      )
      continue
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''))
        i += 1
      }
      blocks.push(
        <ul key={`blk-${keyCounter++}`} className="omx-room-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, members, `ul-${keyCounter}-${idx}`, zeroEchoHint)}</li>
          ))}
        </ul>,
      )
      continue
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items = []
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''))
        i += 1
      }
      blocks.push(
        <ol key={`blk-${keyCounter++}`} className="omx-room-md-list">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item, members, `ol-${keyCounter}-${idx}`, zeroEchoHint)}</li>
          ))}
        </ol>,
      )
      continue
    }

    const paraLines = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !lines[i].trimStart().startsWith('```')
      && !lines[i].trimStart().startsWith('> ')
      && !/^(#{1,3})\s+/.test(lines[i].trim())
      && !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i += 1
    }
    blocks.push(
      <p key={`blk-${keyCounter++}`} className="omx-room-md-p">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInlineMarkdown(pl, members, `p-${keyCounter}-${idx}`, zeroEchoHint)}
          </Fragment>
        ))}
      </p>,
    )
  }

  return blocks
}

function computeMembersPopoverPos(triggerEl) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800
  const width = Math.min(288, Math.max(240, vw - 16))
  const rect = triggerEl?.getBoundingClientRect?.() ?? { top: 44, bottom: 44, right: width + 16, left: 16 }
  const anchorRight = rect.right > 0 ? rect.right : width + 16
  const left = Math.max(8, Math.min(anchorRight - width, vw - width - 8))
  const rawTop = (rect.bottom > 0 ? rect.bottom : 44) + 6
  const top = Math.max(8, Math.min(rawTop, Math.max(8, vh - 260)))
  return { top, left, width }
}

function ReplyGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 4L2 8l4 4" />
      <path d="M2 8h8a4 4 0 0 1 4 4v1" />
    </svg>
  )
}

/**
 * Composer-docked single-focus approval and paused-work card for group rooms.
 * Displays a 1/N switcher when multiple items are pending so the chat feed stays calm.
 */
export function GroupApprovalDock({
  t,
  roomId,
  roomApprovals = [],
  roomPaused = [],
  botById = new Map(),
  readOnly = false,
  busyKey,
  runGuarded,
  botsClient,
  rejectingApprovalId,
  setRejectingApprovalId,
  rejectTriggerRefs,
  activeLang = '',
  mountedRef,
  roomIdRef,
}) {
  const [approvalIdx, setApprovalIdx] = useState(0)
  const localRejectRefs = useRef(new Map())
  const refsMap = rejectTriggerRefs ?? localRejectRefs

  useEffect(() => {
    setApprovalIdx(0)
  }, [roomId])

  useEffect(() => {
    if (roomApprovals.length > 0 && approvalIdx >= roomApprovals.length) {
      setApprovalIdx(Math.max(0, roomApprovals.length - 1))
    }
  }, [roomApprovals.length, approvalIdx])

  if (roomApprovals.length === 0 && roomPaused.length === 0) return null

  const clampedApprIdx = roomApprovals.length > 0 ? Math.min(approvalIdx, roomApprovals.length - 1) : 0
  const activeApproval = roomApprovals[clampedApprIdx]

  return (
    <div className="omx-room-approval-dock" data-omx-room-approval-dock="true">
      {activeApproval && (() => {
        const isRejecting = rejectingApprovalId === activeApproval.id
        return (
          <div
            key={activeApproval.id}
            className="omx-approval-card"
            onKeyDown={event => {
              if (isRejecting && event.key === 'Escape' && !isImeComposing(event)) {
                event.preventDefault()
                event.stopPropagation()
                setRejectingApprovalId?.(null)
                refsMap.current.get(activeApproval.id)?.focus?.()
              }
            }}
          >
            <div className="omx-dock-card-head">
              <div className="omx-task-meta">
                {activeApproval.botId && <span className="omx-task-name">{botById.get(activeApproval.botId)?.name ?? activeApproval.botId}</span>}
                {activeApproval.toolName && <span className="omx-bot-caption">{activeApproval.toolName}</span>}
              </div>
              {roomApprovals.length > 1 && (
                <div className="omx-dock-switcher">
                  <Button
                    size="xs"
                    variant="ghost"
                    staticScale
                    aria-label={t('dockSwitcherPrev')}
                    onClick={() => setApprovalIdx((clampedApprIdx - 1 + roomApprovals.length) % roomApprovals.length)}
                  >
                    ‹
                  </Button>
                  <span className="omx-dock-counter">{t('dockSwitcherCounter', { current: clampedApprIdx + 1, total: roomApprovals.length })}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    staticScale
                    aria-label={t('dockSwitcherNext')}
                    onClick={() => setApprovalIdx((clampedApprIdx + 1) % roomApprovals.length)}
                  >
                    ›
                  </Button>
                </div>
              )}
            </div>
            <p className="omx-task-desc">{resolveApprovalReason(activeApproval, activeLang)}</p>
            <div className="omx-task-actions">
              <Button
                size="sm"
                variant="primary"
                disabled={readOnly || activeApproval.answerable === false || busyKey !== undefined || !botsClient?.resolveApproval}
                loading={busyKey === `approve:${activeApproval.id}`}
                onClick={() => void runGuarded(`approve:${activeApproval.id}`, () => botsClient.resolveApproval(activeApproval.id, 'allowed-once'))}
              >
                {t('allowOnce')}
              </Button>
              <Button
                ref={el => {
                  if (el) refsMap.current.set(activeApproval.id, el)
                  else refsMap.current.delete(activeApproval.id)
                }}
                size="sm"
                variant={isRejecting ? 'secondary' : 'outline'}
                aria-expanded={isRejecting}
                disabled={readOnly || activeApproval.answerable === false || busyKey !== undefined || !botsClient?.resolveApproval}
                loading={busyKey === `reject:${activeApproval.id}`}
                onClick={() => setRejectingApprovalId?.(prev => (prev === activeApproval.id ? null : activeApproval.id))}
              >
                {t('reject')}
              </Button>
            </div>
            {isRejecting && (
              <ApprovalRejectEditor
                t={t}
                disabled={readOnly || activeApproval.answerable === false}
                loading={busyKey === `reject:${activeApproval.id}`}
                onCancel={() => {
                  setRejectingApprovalId?.(null)
                  refsMap.current.get(activeApproval.id)?.focus?.()
                }}
                onConfirm={reason => void runGuarded(`reject:${activeApproval.id}`, async () => {
                  await botsClient.resolveApproval(activeApproval.id, 'rejected', reason ? { reason } : undefined)
                  if (!mountedRef || mountedRef.current) {
                    if (!roomIdRef || roomIdRef.current === roomId) {
                      setRejectingApprovalId?.(null)
                    }
                  }
                })}
              />
            )}
          </div>
        )
      })()}

      {roomPaused.map(work => (
        <div key={work.id} className="omx-pause-card" role="group" aria-label={t(pauseReasonLabelKey(work.reason))}>
          <PausedWorkHeading
            workRef={work.ref}
            from={work.fromName ?? botById.get(work.from)?.name}
            to={work.toName ?? botById.get(work.to)?.name}
          />
          <p className="omx-task-desc">{t(pauseReasonLabelKey(work.reason))}</p>
          {(work.question || work.goal) && <p className="omx-task-sub">{work.question || work.goal}</p>}
          <div className="omx-task-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={readOnly || busyKey !== undefined || !botsClient?.resumeWork}
              loading={busyKey === `resume:${work.id}`}
              onClick={() => void runGuarded(`resume:${work.id}`, () => botsClient.resumeWork(work.id, { resumeChain: work.reason !== 'room_delivery_unknown' }))}
            >
              {t(work.reason === 'room_delivery_unknown' ? 'roomDeliveryReview' : 'resumeWork')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={readOnly || busyKey !== undefined || !botsClient?.cancelWork}
              loading={busyKey === `cancel:${work.id}`}
              onClick={() => void runGuarded(`cancel:${work.id}`, () => botsClient.cancelWork(work.id, {}))}
            >
              {t('cancelWork')}
            </Button>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * DSH slot adapter for conversation.input.dock (order 15) inside group rooms.
 */
export function RoomComposerApprovalDock({ t, sessionId, hooks, botsClient: botsClientProp, useBots }) {
  const botsClient = botsClientProp ?? hooks?.bots
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const room = roomForComposerSession(snapshot, sessionId)
  const [busyKey, setBusyKey] = useState()
  const [actionError, setActionError] = useState()
  const [rejectingApprovalId, setRejectingApprovalId] = useState(null)
  const mountedRef = useRef(true)
  const roomIdRef = useRef(room?.id)
  const inFlightRef = useRef(null)
  roomIdRef.current = room?.id

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    inFlightRef.current = null
    setBusyKey(undefined)
    setRejectingApprovalId(null)
    setActionError(undefined)
  }, [room?.id])

  const roomApprovals = room ? approvalsForRoom(snapshot, room.id) : []

  useEffect(() => {
    if (rejectingApprovalId && !roomApprovals.some(entry => entry.id === rejectingApprovalId)) {
      setRejectingApprovalId(null)
    }
  }, [roomApprovals, rejectingApprovalId])

  if (!room) return null
  const roomPaused = pausedWorksForRoom(snapshot, room.id)
  if (roomApprovals.length === 0 && roomPaused.length === 0 && !actionError) return null

  const readOnly = snapshot?.readOnly === true
  const botById = new Map((snapshot?.bots ?? []).map(b => [b.id, b]))
  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''

  async function runGuarded(key, fn) {
    if (inFlightRef.current !== null || busyKey !== undefined || readOnly) return
    const targetRoomId = room.id
    const token = {}
    inFlightRef.current = token
    setBusyKey(key)
    setActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      if (mountedRef.current && roomIdRef.current === targetRoomId) {
        setActionError(cause?.code ?? 'internal')
      }
      return undefined
    } finally {
      if (inFlightRef.current === token) inFlightRef.current = null
      if (mountedRef.current && roomIdRef.current === targetRoomId) {
        setBusyKey(undefined)
      }
    }
  }

  return (
    <section className="omx-room-composer-dock-slot" aria-label={t('pendingApprovals')}>
      {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}
      <GroupApprovalDock
        t={t}
        roomId={room.id}
        roomApprovals={roomApprovals}
        roomPaused={roomPaused}
        botById={botById}
        readOnly={readOnly}
        busyKey={busyKey}
        runGuarded={runGuarded}
        botsClient={botsClient}
        rejectingApprovalId={rejectingApprovalId}
        setRejectingApprovalId={setRejectingApprovalId}
        activeLang={activeLang}
        mountedRef={mountedRef}
        roomIdRef={roomIdRef}
      />
    </section>
  )
}

export function GroupChatView({
  t,
  useBots,
  hooks,
  botsClient: botsClientProp,
  readCatalogs,
  openSession,
  closeRoom,
  SessionProvider,
  renderSlot,
  sessions: sessionsProp,
  sessionsBridge,
  getSessions,
}) {
  const botsClient = botsClientProp ?? hooks?.bots
  const subscribedSessions = useSyncExternalStore(
    sessionsBridge?.subscribe ?? EMPTY_SUB,
    sessionsBridge?.getSnapshot ?? (() => null),
  )
  const sessions = sessionsProp ?? subscribedSessions ?? getSessions?.()
  const useNativeHost = Boolean(SessionProvider && typeof renderSlot === 'function' && sessions && typeof sessions.retain === 'function')
  const snapshot = useResolvedSnapshot(useBots, botsClient)
  const bots = snapshot?.bots ?? []
  const rooms = snapshot?.rooms ?? []
  const sections = snapshot?.sections ?? []
  const readOnly = snapshot?.readOnly === true
  const activeRoomId = snapshot?.activeRoomId ?? botsClient?.getActiveRoomId?.()

  const room = useMemo(() => {
    if (activeRoomId) return rooms.find(r => r.id === activeRoomId)
    return rooms[0]
  }, [rooms, activeRoomId])

  const [rows, setRows] = useState([])
  const [rowsRoomId, setRowsRoomId] = useState(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingRows, setLoadingRows] = useState(false)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const { draft, sending, failures, activeRequestId } = useSyncExternalStore(
    botsClient?.subscribeRoomComposer ?? EMPTY_SUB,
    () => botsClient?.getRoomComposer?.(room?.id) ?? EMPTY_ROOM_COMPOSER,
  )
  const [busyKey, setBusyKey] = useState()
  const [actionError, setActionError] = useState()
  const [drawerOpen, setDrawerOpen] = useState(() => !(
    typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 960
  ))
  const [drawerTab, setDrawerTab] = useState('settings')
  const [noticeExpanded, setNoticeExpanded] = useState(false)
  const [membersOpen, setMembersOpen] = useState(false)
  const [membersPopoverPos, setMembersPopoverPos] = useState({ top: 48, left: 16, width: 264 })
  const [showJumpLatest, setShowJumpLatest] = useState(false)
  const [unreadBelowCount, setUnreadBelowCount] = useState(0)
  const [, setLiveAgeTick] = useState(0)
  const [ensuredSession, setEnsuredSession] = useState(null)
  const [roomSessionLease, setRoomSessionLease] = useState(null)
  const [connectionFailed, setConnectionFailed] = useState(false)
  const [connectionAttempt, setConnectionAttempt] = useState(0)
  const [rejectingApprovalId, setRejectingApprovalId] = useState(null)
  const rejectTriggerRefs = useRef(new Map())
  const membersTriggerRef = useRef(null)
  const membersPopoverRef = useRef(null)
  const mentionInputRef = useRef(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const pendingPrependAnchorRef = useRef(null)
  const suppressNextAutoScrollRef = useRef(false)
  const prevRowMetaRef = useRef({ roomId: null, count: 0 })
  const showJumpLatestRef = useRef(false)
  const prevNarrowRef = useRef(
    typeof window !== 'undefined' && typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 960,
  )

  const scrollRef = useRef(null)
  const conversationHostRef = useRef(null)
  const mountedRef = useRef(true)
  const roomIdRef = useRef(room?.id)
  const ensuredInflightRef = useRef(null)
  const inFlightRef = useRef(null)
  const loadEarlierTokenRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    const targetRoomId = room?.id
    roomIdRef.current = targetRoomId
    loadEarlierTokenRef.current += 1
    inFlightRef.current = null
    setLoadingEarlier(false)
    setActionError(undefined)
    setBusyKey(undefined)
    setNoticeExpanded(false)
    setMembersOpen(false)
    setShowJumpLatest(false)
    showJumpLatestRef.current = false
    setUnreadBelowCount(0)
    pendingPrependAnchorRef.current = null
    suppressNextAutoScrollRef.current = false
    prevRowMetaRef.current = { roomId: targetRoomId ?? null, count: 0 }
    setRejectingApprovalId(null)
    if (!targetRoomId) {
      setRows([])
      setRowsRoomId(null)
      setHasMore(false)
      setLoadingRows(false)
      return undefined
    }

    const fallbackRows = Array.isArray(room?.log) ? room.log : []
    setRows(fallbackRows)
    setRowsRoomId(fallbackRows.length > 0 ? targetRoomId : null)
    setHasMore(false)

    if (typeof botsClient?.readRoomRows !== 'function') return undefined

    let cancelled = false
    setLoadingRows(true)
    botsClient.readRoomRows(targetRoomId, { limit: 40 }).then(page => {
      if (cancelled || roomIdRef.current !== targetRoomId) return
      if (Array.isArray(page?.rows)) {
        setRows(prev => mergeRows(page.rows, prev))
        setRowsRoomId(targetRoomId)
      }
      setHasMore(Boolean(page?.hasMore))
    }).catch(cause => {
      if (!cancelled && roomIdRef.current === targetRoomId) {
        setActionError(cause?.code ?? 'unavailable')
      }
    }).finally(() => {
      if (!cancelled && roomIdRef.current === targetRoomId) {
        setLoadingRows(false)
      }
    })

    return () => { cancelled = true }
  }, [room?.id, botsClient])

  useEffect(() => {
    if (!room?.id || typeof botsClient?.subscribeRoomEvents !== 'function') return undefined
    const targetRoomId = room.id
    return botsClient.subscribeRoomEvents(ev => {
      if (!ev || ev.roomId !== targetRoomId) return
      if (ev.type === 'room-row' && ev.row) {
        setRows(prev => mergeRows(prev, [ev.row]))
        setRowsRoomId(targetRoomId)
      }
    })
  }, [room?.id, botsClient])

  const relaySessionId = room?.sessionId || (room?.id && ensuredSession?.roomId === room.id ? ensuredSession.sessionId : undefined)
  // Detach the provider in the commit that changes its target. Cleanup can
  // then release the old lease without a mounted provider using its binding.
  const roomSessionRef = useNativeHost
    && roomSessionLease
    && roomSessionLease.sessionId === relaySessionId
    && roomSessionLease.sessions === sessions
    && !roomSessionLease.signal.aborted
    ? roomSessionLease.ref
    : null

  useEffect(() => {
    const targetRoomId = room?.id
    if (!useNativeHost || !targetRoomId || room?.sessionId || readOnly || typeof botsClient?.ensureGroupSession !== 'function') {
      return undefined
    }
    if (ensuredSession?.roomId === targetRoomId && ensuredSession?.sessionId) {
      return undefined
    }
    if (ensuredInflightRef.current === targetRoomId) return undefined
    let cancelled = false
    ensuredInflightRef.current = targetRoomId
    botsClient.ensureGroupSession(targetRoomId)
      .then(res => {
        if (!cancelled && mountedRef.current && res?.sessionId) {
          setEnsuredSession({ roomId: targetRoomId, sessionId: res.sessionId })
        }
      })
      .catch(cause => {
        if (!cancelled && mountedRef.current && roomIdRef.current === targetRoomId) {
          setActionError(cause?.code ?? 'unavailable')
        }
      })
      .finally(() => {
        if (ensuredInflightRef.current === targetRoomId) ensuredInflightRef.current = null
      })
    return () => { cancelled = true }
  }, [useNativeHost, room?.id, room?.sessionId, ensuredSession?.roomId, ensuredSession?.sessionId, readOnly, botsClient])

  useEffect(() => {
    setConnectionFailed(false)
    if (!useNativeHost || !relaySessionId) {
      setRoomSessionLease(null)
      return undefined
    }
    const ac = new AbortController()
    let ref = null
    let lease
    let unsubscribe
    let stopWatchingSession
    const acquire = () => {
      try {
        ref = sessions.retain(relaySessionId, {
          source: 'omnimuxBotsRoom',
          facets: { conversation: true },
          signal: ac.signal,
        })
        lease = { ref, sessionId: relaySessionId, sessions, signal: ac.signal }
        // A remote history failure can resolve ready with openState=error.
        // The room replaces ChatView, so it must also surface later stream errors.
        void ref.ready.then(({ session }) => {
          if (ac.signal.aborted) return
          const update = () => {
            if (ac.signal.aborted) return
            const { openState } = session.getSnapshot()
            setRoomSessionLease(openState === 'open' ? lease : null)
            setConnectionFailed(openState === 'error')
          }
          stopWatchingSession = session.subscribe(update)
          update()
        }, () => {
          if (!ac.signal.aborted) setConnectionFailed(true)
        })
      } catch {
        setConnectionFailed(true)
      }
    }

    // A retained session can already be open before it is listed. Try it first.
    // After a cold start the room ledger can arrive before the Host catalog.
    acquire()
    const list = sessions.list
    if (!ref && list && !Object.hasOwn(list.getSnapshot().byId, relaySessionId)) {
      setConnectionFailed(false)
      const checkCatalog = () => {
        if (ac.signal.aborted || ref || !Object.hasOwn(list.getSnapshot().byId, relaySessionId)) return
        // retain() publishes retention counts synchronously on this same list.
        unsubscribe?.()
        unsubscribe = undefined
        acquire()
      }
      unsubscribe = list.subscribe(checkCatalog)
      // A failed first list request can leave the public phase pending. Share
      // the Host's in-flight request and keep listening even if retry is shown.
      const settled = () => {
        if (ac.signal.aborted || !unsubscribe || ref) return
        checkCatalog()
        if (!ref) setConnectionFailed(true)
      }
      if (typeof sessions.refresh === 'function') void sessions.refresh().then(settled, settled)
      else settled()
    }
    return () => {
      unsubscribe?.()
      stopWatchingSession?.()
      ac.abort()
      try { lease?.ref?.release?.() } catch {}
      setRoomSessionLease(prev => (prev === lease ? null : prev))
    }
  }, [useNativeHost, sessions, relaySessionId, connectionAttempt])

  useEffect(() => {
    const sid = useNativeHost && relaySessionId ? relaySessionId : undefined
    if (!sid) return undefined
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    try { wb?.setActiveEmbeddedSessionId?.(sid) } catch {}
    return () => {
      const cleanupWb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
      try { cleanupWb?.setActiveEmbeddedSessionId?.(undefined, sid) } catch {}
    }
  }, [useNativeHost, relaySessionId])

  useEffect(() => {
    if (!membersOpen) return undefined
    const update = () => setMembersPopoverPos(computeMembersPopoverPos(membersTriggerRef.current))
    update()
    focusFirstFocusable(membersPopoverRef.current)
    const onKeyDown = event => {
      if (event.key === 'Tab') {
        trapDialogFocus(membersPopoverRef.current, event)
        return
      }
      if (isImeComposing(event) || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMembersOpen(false)
      membersTriggerRef.current?.focus?.()
    }
    const onPointerDown = event => {
      if (containsNode(membersPopoverRef.current, event.target) || containsNode(membersTriggerRef.current, event.target)) return
      setMembersOpen(false)
    }
    window.addEventListener('resize', update)
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('resize', update)
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [membersOpen])

  useEffect(() => {
    showJumpLatestRef.current = showJumpLatest
    if (!showJumpLatest) setUnreadBelowCount(0)
  }, [showJumpLatest])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onResize = () => {
      const narrow = typeof window.innerWidth === 'number' && window.innerWidth > 0 && window.innerWidth < 960
      if (!prevNarrowRef.current && narrow) {
        setDrawerOpen(false)
      }
      prevNarrowRef.current = narrow
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const el = conversationHostRef.current?.querySelector?.('[data-conversation-scroll]') ?? scrollRef.current
    if (!el) return undefined
    const syncJump = () => {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight
      const next = dist > JUMP_LATEST_THRESHOLD_PX
      showJumpLatestRef.current = next
      setShowJumpLatest(next)
      if (!next) setUnreadBelowCount(0)
    }
    syncJump()
    el.addEventListener('scroll', syncJump, { passive: true })
    return () => el.removeEventListener('scroll', syncJump)
  }, [rows.length, roomSessionRef, room?.id])

  const activeSpeakers = room ? activeSpeakersForRoom(snapshot, room.id) : []
  const hasActiveSpeakers = activeSpeakers.length > 0
  useEffect(() => {
    if (!hasActiveSpeakers) return undefined
    const id = setInterval(() => setLiveAgeTick(v => v + 1), 30_000)
    return () => clearInterval(id)
  }, [hasActiveSpeakers])
  const initialScrolledRef = useRef({ roomId: null, el: null })

  useEffect(() => {
    initialScrolledRef.current = { roomId: null, el: null }
  }, [room?.id])

  useLayoutEffect(() => {
    const el = conversationHostRef.current?.querySelector?.('[data-conversation-scroll]') ?? scrollRef.current
    const anchor = pendingPrependAnchorRef.current
    if (anchor && anchor.roomId !== room?.id) {
      pendingPrependAnchorRef.current = null
    } else if (anchor && anchor.roomId === rowsRoomId) {
      pendingPrependAnchorRef.current = null
      if (el && rows.length > anchor.prevCount) {
        el.scrollTop = anchor.scrollTop + Math.max(0, el.scrollHeight - anchor.scrollHeight)
        suppressNextAutoScrollRef.current = true
        const extraLive = rows.length - anchor.prevCount - (anchor.addedOlder ?? 0)
        if (extraLive > 0 && showJumpLatestRef.current) {
          setUnreadBelowCount(prev => prev + extraLive)
        }
        prevRowMetaRef.current = { roomId: rowsRoomId, count: rows.length }
        return
      }
    }
    if (rowsRoomId === room?.id && prevRowMetaRef.current.roomId === room?.id && rows.length > prevRowMetaRef.current.count) {
      if (showJumpLatestRef.current) {
        const delta = rows.length - prevRowMetaRef.current.count
        setUnreadBelowCount(prev => prev + delta)
      }
    }
    prevRowMetaRef.current = { roomId: rowsRoomId, count: rows.length }
  }, [rows.length, rowsRoomId, room?.id])

  useEffect(() => {
    const el = conversationHostRef.current?.querySelector?.('[data-conversation-scroll]') ?? scrollRef.current
    if (!el) return
    if (suppressNextAutoScrollRef.current) {
      suppressNextAutoScrollRef.current = false
      return
    }
    const alreadyScrolled = initialScrolledRef.current.roomId === room?.id && initialScrolledRef.current.el === el
    if (rowsRoomId === room?.id && rows.length > 0 && !alreadyScrolled) {
      el.scrollTop = el.scrollHeight
      showJumpLatestRef.current = false
      setShowJumpLatest(false)
      setUnreadBelowCount(0)
      initialScrolledRef.current = { roomId: room?.id, el }
      return
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (nearBottom) {
      el.scrollTop = el.scrollHeight
      showJumpLatestRef.current = false
      setShowJumpLatest(false)
      setUnreadBelowCount(0)
    }
  }, [rows.length, rowsRoomId, activeSpeakers.length, roomSessionRef, room?.id])

  const botById = useMemo(() => new Map(bots.map(b => [b.id, b])), [bots])
  const memberBots = useMemo(
    () => (room?.members ?? []).map(id => botById.get(id)).filter(Boolean),
    [room?.members, botById],
  )
  const copyLabel = t('copy')
  const copiedLabel = t('copied')
  const footnotesLabel = t('footnotes')
  const markdownLabels = useMemo(
    () => ({ code: { copyLabel, copiedLabel }, footnotes: footnotesLabel }),
    [copyLabel, copiedLabel, footnotesLabel],
  )

  const roomApprovals = room ? approvalsForRoom(snapshot, room.id) : []

  useEffect(() => {
    if (rejectingApprovalId && !roomApprovals.some(entry => entry.id === rejectingApprovalId)) {
      setRejectingApprovalId(null)
    }
  }, [roomApprovals, rejectingApprovalId])

  if (!room) {
    return <div className="omx-room-stage" data-panel-id="omnimux-bots:room">
      <div className="omx-room-empty-guard">
        <EmptyState
          icon={<IconUsersOutlineRegular size={24} />}
          title={t('groupMissingTitle')}
          description={t('groupMissingDesc')}
          action={typeof closeRoom === 'function' ? <Button size="sm" variant="primary" onClick={closeRoom}>
            {t('backToChat')}
          </Button> : undefined}
        />
      </div>
    </div>
  }

  const activeSpeakerIds = new Set(activeSpeakers.map(s => s.botId))
  const roomPaused = pausedWorksForRoom(snapshot, room.id)
  const roomDelegations = delegationsForRoom(snapshot, room.id)
  const relayFailures = snapshot?.relayFailures?.filter(entry => entry.roomId === room.id) ?? []
  const sendFailure = failures[0]
  const activeLang = typeof document !== 'undefined' ? document.documentElement?.lang : ''
  const goal = room.goal

  async function runGuarded(key, fn) {
    if (inFlightRef.current !== null || busyKey !== undefined || readOnly) return
    const targetRoomId = room.id
    const token = {}
    inFlightRef.current = token
    setBusyKey(key)
    setActionError(undefined)
    try {
      return await fn()
    } catch (cause) {
      if (mountedRef.current && roomIdRef.current === targetRoomId) {
        setActionError(cause?.code ?? 'internal')
      }
      return undefined
    } finally {
      if (inFlightRef.current === token) inFlightRef.current = null
      if (mountedRef.current && roomIdRef.current === targetRoomId) {
        setBusyKey(undefined)
      }
    }
  }

  async function handleLoadEarlier() {
    if (!botsClient?.readRoomRows || loadingEarlier || rows.length === 0) return
    const firstSeq = rows[0]?.seq
    if (!Number.isInteger(firstSeq)) return
    const targetRoomId = room.id
    const token = ++loadEarlierTokenRef.current
    setLoadingEarlier(true)
    setActionError(undefined)
    try {
      const page = await botsClient.readRoomRows(targetRoomId, { beforeSeq: firstSeq, limit: 40 })
      if (!mountedRef.current || roomIdRef.current !== targetRoomId || loadEarlierTokenRef.current !== token) return
      if (Array.isArray(page?.rows) && page.rows.length > 0) {
        const latestRows = rowsRef.current
        const existingSeqs = new Set(latestRows.map(r => r?.seq).filter(Number.isInteger))
        const addedOlder = page.rows.filter(r => !Number.isInteger(r?.seq) || !existingSeqs.has(r.seq)).length
        const el = conversationHostRef.current?.querySelector?.('[data-conversation-scroll]') ?? scrollRef.current
        if (addedOlder > 0 && el) {
          pendingPrependAnchorRef.current = {
            roomId: targetRoomId,
            prevCount: latestRows.length,
            addedOlder,
            scrollHeight: el.scrollHeight,
            scrollTop: el.scrollTop,
          }
        }
        setRows(prev => mergeRows(page.rows, prev))
        setRowsRoomId(targetRoomId)
      }
      setHasMore(Boolean(page?.hasMore))
    } catch (cause) {
      if (mountedRef.current && roomIdRef.current === targetRoomId && loadEarlierTokenRef.current === token) {
        setActionError(cause?.code ?? 'unavailable')
      }
    } finally {
      if (mountedRef.current && roomIdRef.current === targetRoomId && loadEarlierTokenRef.current === token) {
        setLoadingEarlier(false)
      }
    }
  }

  async function handleSend(retryId) {
    if (readOnly || !botsClient?.sendRoomDraft) return
    const targetRoomId = room.id
    const res = await botsClient.sendRoomDraft(targetRoomId, retryId)
    if (mountedRef.current && roomIdRef.current === targetRoomId && res?.row) {
      setRows(prev => mergeRows(prev, [res.row]))
    }
  }

  function handleOpenGoal() {
    setDrawerOpen(true)
    setDrawerTab('settings')
  }

  function handleReplyToMember(targetName) {
    if (readOnly) return
    if (useNativeHost && relaySessionId && triggerRoomReply(relaySessionId, targetName)) {
      return
    }
    const allLabel = t('mentionAllName')
    const nextDraft = applyLeadingReplyTarget(draft, targetName, memberBots, allLabel)
    botsClient?.setRoomDraft?.(room.id, nextDraft)
    queueMicrotask(() => {
      mentionInputRef.current?.focus?.()
    })
  }

  function handleJumpToLatest() {
    const el = conversationHostRef.current?.querySelector?.('[data-conversation-scroll]') ?? scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    showJumpLatestRef.current = false
    setShowJumpLatest(false)
    setUnreadBelowCount(0)
  }

  const memberCount = memberBots.length || (room.members?.length ?? 0)
  const clusterBots = memberBots.slice(0, MAX_HEADER_CLUSTER_AVATARS)
  const hasAnyMemberApproval = roomApprovals.length > 0
  const hasAnyMemberBusy = activeSpeakers.length > 0
  const membersPopoverStyle = {
    '--omnimux-bots-popover-top': `${membersPopoverPos.top}px`,
    '--omnimux-bots-popover-left': `${membersPopoverPos.left}px`,
    '--omnimux-bots-popover-width': `${membersPopoverPos.width}px`,
  }
  const activeSpeakerNames = activeSpeakers
    .map(s => botById.get(s.botId)?.name ?? s.botId)
    .filter(Boolean)
    .join(', ')

  const inNativeHeaderScroll = Boolean(useNativeHost && roomSessionRef && roomSessionRef.sessionId === relaySessionId)

  return <div className="omx-room-stage" data-panel-id="omnimux-bots:room">
    <div className="omx-room-main">
      <header className="omx-room-header">
        <div className="omx-room-header-top">
          <div className="omx-room-title-group">
            <h1 className="omx-room-title">{room.name}</h1>
            {goal && <Button
              size="xs"
              variant="outline"
              className="omx-room-goal-pill"
              onClick={handleOpenGoal}
            >
              <span className="omx-room-goal-pill-title">{`${t('goalLabel')} ${goal.title || ''}`.trim()}</span>
              {goal.stages?.length > 0 && (
                <span className="omx-bot-caption">
                  {`${Math.min(Math.max((Number.isFinite(goal.current) ? goal.current : 0) + 1, 1), goal.stages.length)}/${goal.stages.length}`}
                </span>
              )}
            </Button>}
          </div>
          <div className="omx-room-header-actions">
            {!inNativeHeaderScroll && activeSpeakers.length > 0 && <Button
              size="xs"
              variant="danger"
              leadingIcon={<IconStopFillRegular size={11} />}
              disabled={readOnly || busyKey !== undefined}
              loading={busyKey === 'stop:all'}
              onClick={() => void runGuarded('stop:all', () => botsClient.stopGroup(room.id, {}))}
            >
              {t('stopAll')}
            </Button>}
            <Button
              ref={membersTriggerRef}
              size="xs"
              variant="ghost"
              staticScale
              className="omx-room-members-trigger"
              aria-expanded={membersOpen}
              aria-haspopup="dialog"
              aria-label={t('roomMembersTriggerLabel', { count: memberCount })}
              onClick={() => {
                if (!membersOpen) setMembersPopoverPos(computeMembersPopoverPos(membersTriggerRef.current))
                setMembersOpen(prev => !prev)
              }}
            >
              <span className="omx-room-cluster-stack" aria-hidden="true">
                {clusterBots.map(member => (
                  <span key={member.id} className="omx-room-cluster-avatar">
                    <BotAvatar bot={member} size={20} />
                  </span>
                ))}
              </span>
              <span className="omx-room-cluster-count">{memberCount}</span>
              {(hasAnyMemberApproval || hasAnyMemberBusy) && (
                <span
                  className="omx-room-cluster-dot"
                  data-state={hasAnyMemberApproval ? 'waiting' : 'running'}
                  aria-hidden="true"
                />
              )}
            </Button>
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={t(drawerOpen ? 'closeGroupDrawer' : 'openGroupDrawer')}
              title={t(drawerOpen ? 'closeGroupDrawer' : 'openGroupDrawer')}
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(prev => !prev)}
            >
              <IconSlidersTwoOutlineRegular size={16} />
            </IconButton>
          </div>
        </div>

        {room.notice && <div className="omx-room-notice-bar">
          <Button
            size="xs"
            variant="ghost"
            title={t(noticeExpanded ? 'noticeToggleCollapse' : 'noticeToggleExpand')}
            leadingIcon={noticeExpanded ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
            aria-expanded={noticeExpanded}
            onClick={() => setNoticeExpanded(prev => !prev)}
          >
            {t('groupNotice')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            staticScale
            className="omx-room-notice-toggle-text"
            title={t(noticeExpanded ? 'noticeToggleCollapse' : 'noticeToggleExpand')}
            aria-expanded={noticeExpanded}
            onClick={() => setNoticeExpanded(prev => !prev)}
          >
            <span className="omx-room-notice-text" data-expanded={noticeExpanded || undefined}>{room.notice}</span>
          </Button>
        </div>}

        {membersOpen && createPortalSafe(
          <div
            ref={membersPopoverRef}
            className="omx-room-members-popover"
            role="dialog"
            aria-label={t('groupMembers')}
            style={membersPopoverStyle}
          >
            <div className="omx-room-members-pop-head">
              <span className="omx-bot-caption">
                {`${t('memberCount', { count: memberCount })} ${room.mode === 'admin' ? t('replyModeAdmin') : t('replyModeEveryone')}`}
              </span>
            </div>
            <div className="omx-room-members-pop-list">
              {memberBots.map(member => {
                const isBusy = activeSpeakerIds.has(member.id)
                const hasApproval = roomApprovals.some(a => a.botId === member.id)
                const statusText = hasApproval ? t('waitingApproval') : (isBusy ? t('workingBadge') : t('roomMemberIdle'))
                return <div key={member.id} className="omx-room-members-pop-row" data-busy={isBusy || undefined}>
                  <div className="omx-room-members-pop-info">
                    <BotAvatar bot={member} size={22} />
                    <div className="omx-room-members-pop-copy">
                      <span className="omx-room-member-name">{member.name}</span>
                      <span className="omx-bot-caption">{statusText}</span>
                    </div>
                  </div>
                  <div className="omx-room-members-pop-actions">
                    {isBusy && (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={t('stopMemberAria', { name: member.name })}
                        disabled={readOnly || busyKey !== undefined}
                        loading={busyKey === `stop:${member.id}`}
                        onClick={() => void runGuarded(`stop:${member.id}`, () => botsClient.stopGroup(room.id, { botId: member.id }))}
                      >
                        {t('stopMember')}
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={readOnly}
                      onClick={() => {
                        setMembersOpen(false)
                        handleReplyToMember(member.name)
                      }}
                    >
                      {t('roomMemberMentionAction')}
                    </Button>
                  </div>
                </div>
              })}
            </div>
            <div className="omx-room-members-pop-foot">
              <Button
                size="xs"
                variant="ghost"
                staticScale
                className="omx-room-members-open-settings"
                onClick={() => {
                  setMembersOpen(false)
                  setDrawerOpen(true)
                  setDrawerTab('settings')
                }}
              >
                {t('roomOpenSettings')}
              </Button>
            </div>
          </div>,
          document.body,
        )}
      </header>

      {(relayFailures.length > 0 || actionError) && <div className="omx-room-alerts">
        {actionError && <p className="omx-task-error" role="alert">{t(errorKey(actionError))}</p>}
        {relayFailures.length > 0 && <div className="omx-room-relay-recoveries">
          {relayFailures.map(failure => <RoomSendRecovery
            key={failure.id}
            failure={failure}
            t={t}
            busy={busyKey === `relay:${failure.id}`}
            readOnly={readOnly || busyKey !== undefined || typeof botsClient?.retryGroupRelay !== 'function'}
            onRetry={() => void runGuarded(`relay:${failure.id}`, () => botsClient.retryGroupRelay(room.id, failure.id))}
          />)}
        </div>}
      </div>}

      {(() => {
        const isRoomEmpty = !loadingRows && rows.length === 0 && !hasMore
        let lastUserIdx = -1
        let lastBotIdx = -1
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const item = rows[i]
          if (!item) continue
          const itemFailed = item.kind === 'failed' || Boolean(item.error)
          const itemEvent = !itemFailed && (
            Boolean(item.passed || item.kind === 'passed' || item.text === '[PASS]')
            || item.kind === 'stopped'
            || item.text === '[Stopped]'
          )
          if (itemEvent) continue
          if (lastUserIdx === -1 && item.from === 'user') lastUserIdx = i
          else if (lastBotIdx === -1 && item.from !== 'user' && item.from !== 'system' && item.kind !== 'notice') lastBotIdx = i
          if (lastUserIdx !== -1 && lastBotIdx !== -1) break
        }

        const inNativeScroll = Boolean(useNativeHost && roomSessionRef && roomSessionRef.sessionId === relaySessionId)
        const scrollContent = <>
          {hasMore && <div className="omx-room-load-more">
            <Button size="xs" variant="ghost" loading={loadingEarlier} onClick={handleLoadEarlier}>
              {t('loadEarlierMessages')}
            </Button>
          </div>}

          {loadingRows && rows.length === 0 && (
            <div className="omx-room-loading-skeleton" role="status" aria-label={t('groupLoadingMessages')}>
              <span className="omx-sr-only">{t('groupLoadingMessages')}</span>
              <span className="omx-room-skeleton-line" data-width="short" aria-hidden="true" />
              <span className="omx-room-skeleton-line" data-width="wide" aria-hidden="true" />
              <span className="omx-room-skeleton-line" data-width="short" aria-hidden="true" />
            </div>
          )}

          {isRoomEmpty && (
            <div className="omx-room-empty-state">
              <EmptyState
                compact
                icon={<IconUsersOutlineRegular size={22} aria-hidden="true" />}
                title={t('groupEmptyMessages')}
                description={memberBots.length > 0 && !readOnly ? t('groupEmptyHint') : undefined}
                action={!readOnly && !draft.trim() && memberBots.length > 0 ? (
                  <div className="omx-room-empty-starters">
                    {memberBots.slice(0, 4).map(member => (
                      <Button
                        key={member.id}
                        size="xs"
                        variant="outline"
                        staticScale
                        onClick={() => handleReplyToMember(member.name)}
                      >
                        <BotAvatar bot={member} size={16} />
                        <span>{`@${member.name}`}</span>
                      </Button>
                    ))}
                  </div>
                ) : undefined}
              />
            </div>
          )}

          {rows.length > 0 && <ol className="omx-room-messages">
            {(() => {
              const items = []
              let lastDayKey = ''
              let i = 0
              while (i < rows.length) {
                const row = rows[i]
                const dayKey = localDayKey(row?.ts)
                if (dayKey && lastDayKey && dayKey !== lastDayKey) {
                  items.push(
                    <li key={`date-${dayKey}-${row.seq ?? i}`} className="omx-room-date-sep" data-date-key={dayKey}>
                      <span>{formatDayLabel(row.ts, t)}</span>
                    </li>,
                  )
                }
                if (dayKey) lastDayKey = dayKey

                if (isPassedRow(row)) {
                  const run = []
                  while (i < rows.length && isPassedRow(rows[i])) {
                    const pRow = rows[i]
                    const pDay = localDayKey(pRow?.ts)
                    if (run.length > 0 && pDay && lastDayKey && pDay !== lastDayKey) break
                    if (pDay) lastDayKey = pDay
                    const pUser = pRow.from === 'user'
                    const pSys = pRow.from === 'system' || pRow.kind === 'notice'
                    const pBot = !pUser && !pSys ? botById.get(pRow.from) : undefined
                    const pLabel = pUser
                      ? t('userSender')
                      : (pSys ? (pRow.fromName || t('systemSender')) : speakerOf({ who: pRow.fromName ?? pBot?.name ?? pRow.from, botId: pRow.from }))
                    run.push({
                      key: pRow.seq ?? `pass-${i}`,
                      seq: pRow.seq,
                      role: pUser ? 'user' : (pSys ? 'system' : 'bot'),
                      memberObj: pBot,
                      senderLabel: pLabel,
                      timeStr: formatTime(pRow.ts),
                    })
                    i += 1
                  }
                  if (run.length >= 2) {
                    items.push(<CollapsiblePassGroup key={`pass-group-${run[0].key}-${run.length}`} entries={run} t={t} />)
                  } else {
                    const single = run[0]
                    items.push(
                      <li
                        key={single.key}
                        className="omx-room-event"
                        data-room-event="pass"
                        data-role={single.role}
                        data-seq={single.seq}
                      >
                        {single.memberObj && <BotAvatar bot={single.memberObj} size={14} />}
                        <span className="omx-room-event-text">{t('roomEventPassed', { name: single.senderLabel })}</span>
                        {single.timeStr && <time className="omx-room-msg-time">{single.timeStr}</time>}
                      </li>,
                    )
                  }
                  continue
                }

                const idx = i
                i += 1
                const isUser = row.from === 'user'
                const isSystem = row.from === 'system' || row.kind === 'notice'
                const memberObj = !isUser && !isSystem ? botById.get(row.from) : undefined
                const senderLabel = isUser
                  ? t('userSender')
                  : (isSystem
                      ? (row.fromName || t('systemSender'))
                      : speakerOf({ who: row.fromName ?? memberObj?.name ?? row.from, botId: row.from }))
                const mentions = mentionSpans(row.text ?? '', memberBots)
                const isZeroEcho = !isUser && !isSystem && row.route?.kind === 'visible' && mentions.length > 0
                const isStopped = row.kind === 'stopped' || row.text === '[Stopped]'
                const isFailed = row.kind === 'failed' || Boolean(row.error)
                const timeStr = formatTime(row.ts)

                if (isStopped && !isFailed) {
                  items.push(
                    <li
                      key={row.seq ?? `row-${idx}`}
                      className="omx-room-event"
                      data-room-event="stopped"
                      data-role={isUser ? 'user' : (isSystem ? 'system' : 'bot')}
                      data-seq={row.seq}
                    >
                      {memberObj && <BotAvatar bot={memberObj} size={14} />}
                      <span className="omx-room-event-text">
                        {t('roomEventStopped', { name: senderLabel })}
                      </span>
                      {timeStr && <time className="omx-room-msg-time">{timeStr}</time>}
                    </li>,
                  )
                  continue
                }

                if (isUser) {
                  const userContent = renderTextWithMentions(row.text ?? '', memberBots, `u-${row.seq ?? idx}`)
                  const userBubble = isReactComponent(UserMessageBubble)
                    ? <UserMessageBubble className="omx-room-user-bubble">{userContent}</UserMessageBubble>
                    : <div className="omx-room-user-bubble">{userContent}</div>
                  const unasked = isUnaskedOwnerRow(rows, idx, activeSpeakers.length)
                  items.push(
                    <li
                      key={row.seq ?? `row-${idx}`}
                      className="omx-room-msg"
                      data-role="user"
                      data-seq={row.seq}
                      data-latest={idx === lastUserIdx ? 'true' : undefined}
                    >
                      <div className="omx-room-user-stack">
                        {row.text ? userBubble : null}
                        {renderRoomFiles(row.files, t('roomFilesLabel'))}
                        {unasked && (
                          <p className="omx-room-unasked" data-group-unasked="true">{t('roomNoBotAsked')}</p>
                        )}
                        {(timeStr || row.text || isFailed) && (
                          <div className="omx-room-msg-actions" data-align="end">
                            {isFailed && <Badge size="sm" variant="error">{t('failed')}</Badge>}
                            {timeStr && <time className="omx-room-msg-time">{timeStr}</time>}
                            {row.text ? <RoomCopyButton text={row.text} t={t} /> : null}
                          </div>
                        )}
                      </div>
                    </li>,
                  )
                  continue
                }

                if (isSystem) {
                  items.push(
                    <li
                      key={row.seq ?? `row-${idx}`}
                      className="omx-room-msg"
                      data-role="system"
                      data-seq={row.seq}
                    >
                      <div className="omx-room-msg-head">
                        <strong className="omx-room-msg-author">{senderLabel}</strong>
                        {timeStr && <time className="omx-room-msg-time">{timeStr}</time>}
                        {isFailed && <Badge size="sm" variant="error">{t('failed')}</Badge>}
                        {row.reason === 'goal' && <Badge size="sm" variant="brand">{t('goalLabel')}</Badge>}
                      </div>
                      <div className="omx-room-msg-body">
                        {renderSafeMarkdown(row.text ?? '', memberBots)}
                        {renderRoomFiles(row.files, t('roomFilesLabel'))}
                      </div>
                    </li>,
                  )
                  continue
                }

                const isAdminSender = room.admin === row.from
                const useNativeMarkdown = isReactComponent(MarkdownText)
                const prevRow = idx > 0 ? rows[idx - 1] : null
                const prevFailed = Boolean(prevRow && (prevRow.kind === 'failed' || prevRow.error))
                const prevEvent = Boolean(prevRow && !prevFailed && (
                  isPassedRow(prevRow)
                  || prevRow.kind === 'stopped'
                  || prevRow.text === '[Stopped]'
                ))
                const prevIsBot = Boolean(prevRow && prevRow.from !== 'user' && prevRow.from !== 'system' && prevRow.kind !== 'notice' && !prevEvent && !prevFailed)
                const withinGroupWindow = Boolean(
                  prevIsBot
                  && !isFailed
                  && prevRow.from === row.from
                  && !row.lateReply
                  && !prevRow.lateReply
                  && Number.isFinite(row.ts)
                  && Number.isFinite(prevRow.ts)
                  && row.ts >= prevRow.ts
                  && row.ts - prevRow.ts <= MESSAGE_GROUP_WINDOW_MS,
                )
                const rawText = String(row.text ?? '')
                const failedDetailText = isFailed && row.error ? resolveRoomRowError(row.error, t) : ''
                const trimmedRaw = rawText.trim()
                const hideRedundantErrorText = Boolean(
                  isFailed && failedDetailText && (
                    (typeof row.error === 'string' && trimmedRaw === `[Error: ${row.error.trim()}]`)
                    || trimmedRaw === `[Error: ${failedDetailText}]`
                    || trimmedRaw === failedDetailText
                  ),
                )
                items.push(
                  <li
                    key={row.seq ?? `row-${idx}`}
                    className="omx-room-msg"
                    data-role="bot"
                    data-seq={row.seq}
                    data-grouped={withinGroupWindow ? 'true' : undefined}
                    data-latest={idx === lastBotIdx ? 'true' : undefined}
                  >
                    <div className="omx-room-msg-head">
                      {memberObj && <BotAvatar bot={memberObj} size={20} />}
                      <strong className="omx-room-msg-author">{senderLabel}</strong>
                      {isAdminSender && <span className="omx-bot-caption">{t('groupAdminBadge')}</span>}
                      {row.lateReply && <span className="omx-bot-caption">{t('lateReplyBadge')}</span>}
                      {isFailed && <Badge size="sm" variant="error">{t('failed')}</Badge>}
                      {timeStr && <time className="omx-room-msg-time">{timeStr}</time>}
                    </div>
                    <div className="omx-room-msg-body">
                      {!hideRedundantErrorText && (useNativeMarkdown
                        ? <RoomMarkdownWithMentions
                            text={rawText}
                            memberBots={memberBots}
                            labels={markdownLabels}
                            isZeroEcho={isZeroEcho}
                            zeroEchoHint={t('zeroEchoHint')}
                          />
                        : renderSafeMarkdown(rawText, memberBots, isZeroEcho ? { zeroEchoHint: t('zeroEchoHint') } : undefined))}
                      {failedDetailText && <p className="omx-room-failed-detail" role="alert">{failedDetailText}</p>}
                      {renderRoomFiles(row.files, t('roomFilesLabel'))}
                    </div>
                    {row.text ? (
                      <div className="omx-room-msg-actions" data-align="start">
                        <Button
                          size="xs"
                          variant="ghost"
                          staticScale
                          className="omx-room-reply-btn"
                          data-omx-reply-target={senderLabel}
                          leadingIcon={<ReplyGlyph />}
                          disabled={readOnly}
                          onClick={() => handleReplyToMember(memberObj?.name ?? senderLabel)}
                        >
                          {t('roomReplyAction')}
                        </Button>
                        <RoomCopyButton text={row.text} t={t} />
                      </div>
                    ) : null}
                  </li>,
                )
              }
              return items
            })()}
          </ol>}

          {activeSpeakers.length > 0 && (() => {
            const speakerAvatars = activeSpeakers.slice(0, 3).map(s => botById.get(s.botId)).filter(Boolean)
            const earliestStartedAt = activeSpeakers
              .map(s => s.startedAt)
              .filter(ts => Number.isFinite(ts) && ts > 0)
              .sort((a, b) => a - b)[0]
            const liveAgeText = earliestStartedAt ? formatRelativeAge(earliestStartedAt, t) : ''
            const speakerIds = new Set(activeSpeakers.map(s => s.botId))
            const speakerWorkIds = new Set(activeSpeakers.map(s => s.workId).filter(Boolean))
            const activeLiveTool = (snapshot?.works ?? []).find(
              w => w?.roomId === room.id
                && w?.status === 'running'
                && (speakerWorkIds.has(w?.workId) || speakerIds.has(w?.toBotId))
                && w?.liveTool?.name,
            )?.liveTool?.name
            return (
              <div className="omx-room-live-speaker" role="status">
                <span className="omx-room-live-speaker-info">
                  <span className="omx-room-live-dot" aria-hidden="true" />
                  {speakerAvatars.length > 0 && (
                    <span className="omx-room-live-avatars" aria-hidden="true">
                      {speakerAvatars.map(bot => (
                        <span key={bot.id} className="omx-room-live-avatar">
                          <BotAvatar bot={bot} size={18} />
                        </span>
                      ))}
                    </span>
                  )}
                  <span>{t('roomLiveSpeakerRunning', { names: activeSpeakerNames || t('workingBadge') })}</span>
                  {activeLiveTool && (
                    <Badge size="sm" variant="info">{t('roomLiveTool', { tool: activeLiveTool })}</Badge>
                  )}
                  {liveAgeText && <span className="omx-room-live-age">{liveAgeText}</span>}
                </span>
                <span className="omx-room-live-speaker-actions">
                  {activeSpeakers.map(speaker => {
                    const speakerName = botById.get(speaker.botId)?.name ?? speaker.botId
                    const label = activeSpeakers.length > 1 ? `${t('stopMember')} ${speakerName}` : t('stopMember')
                    return (
                      <Button
                        key={speaker.botId}
                        size="xs"
                        variant="ghost"
                        aria-label={t('stopMemberAria', { name: speakerName })}
                        disabled={readOnly || busyKey !== undefined}
                        loading={busyKey === `stop:${speaker.botId}`}
                        onClick={() => void runGuarded(`stop:${speaker.botId}`, () => botsClient.stopGroup(room.id, { botId: speaker.botId }))}
                      >
                        {label}
                      </Button>
                    )
                  })}
                </span>
              </div>
            )
          })()}
          {inNativeScroll && showJumpLatest && (
            <Button
              size="xs"
              variant="secondary"
              className="omx-room-jump-latest-sticky"
              leadingIcon={<IconChevronDownOutlineRegular size={12} aria-hidden="true" />}
              onClick={handleJumpToLatest}
            >
              {unreadBelowCount > 0 ? t('roomJumpToLatestUnread', { count: unreadBelowCount }) : t('roomJumpToLatest')}
            </Button>
          )}
        </>

        if (inNativeScroll) {
          return (
            <div className="omx-room-scroll-wrap">
              <div ref={conversationHostRef} className="omx-room-conversation">
                <RoomTranscriptContext.Provider value={{ scrollContent, isEmpty: isRoomEmpty }}>
                  <SessionProvider session={roomSessionRef}>
                    {renderSlot('omnimux-bots.room.conversation', {})}
                  </SessionProvider>
                </RoomTranscriptContext.Provider>
              </div>
            </div>
          )
        }

        if (useNativeHost) {
          return <>
            <div className="omx-room-scroll-wrap">
              <div ref={scrollRef} className="omx-room-scroll">
                {scrollContent}
              </div>
              {showJumpLatest && (
                <Button
                  size="xs"
                  variant="secondary"
                  className="omx-room-jump-latest"
                  leadingIcon={<IconChevronDownOutlineRegular size={12} aria-hidden="true" />}
                  onClick={handleJumpToLatest}
                >
                  {unreadBelowCount > 0 ? t('roomJumpToLatestUnread', { count: unreadBelowCount }) : t('roomJumpToLatest')}
                </Button>
              )}
            </div>
            {(roomApprovals.length > 0 || roomPaused.length > 0) && (
              <div className="omx-room-composer-shell">
                <GroupApprovalDock
                  t={t}
                  roomId={room.id}
                  roomApprovals={roomApprovals}
                  roomPaused={roomPaused}
                  botById={botById}
                  readOnly={readOnly}
                  busyKey={busyKey}
                  runGuarded={runGuarded}
                  botsClient={botsClient}
                  rejectingApprovalId={rejectingApprovalId}
                  setRejectingApprovalId={setRejectingApprovalId}
                  rejectTriggerRefs={rejectTriggerRefs}
                  activeLang={activeLang}
                  mountedRef={mountedRef}
                  roomIdRef={roomIdRef}
                />
              </div>
            )}
            <div className="omx-room-composer-connecting" role="status">
              <span className="omx-bot-caption">
                {readOnly ? t('readOnlyWindowHint') : connectionFailed ? t('roomComposerFailed') : t('roomComposerUnavailable')}
              </span>
              {!readOnly && connectionFailed && (
                <Button size="sm" variant="ghost" onClick={() => setConnectionAttempt(value => value + 1)}>
                  {t('retry')}
                </Button>
              )}
            </div>
          </>
        }

        return <>
          <div className="omx-room-scroll-wrap">
            <div ref={scrollRef} className="omx-room-scroll">
              {scrollContent}
            </div>
            {showJumpLatest && (
              <Button
                size="xs"
                variant="secondary"
                className="omx-room-jump-latest"
                leadingIcon={<IconChevronDownOutlineRegular size={12} aria-hidden="true" />}
                onClick={handleJumpToLatest}
              >
                {unreadBelowCount > 0 ? t('roomJumpToLatestUnread', { count: unreadBelowCount }) : t('roomJumpToLatest')}
              </Button>
            )}
          </div>

          <div className="omx-room-composer-shell">
            <GroupApprovalDock
              t={t}
              roomId={room.id}
              roomApprovals={roomApprovals}
              roomPaused={roomPaused}
              botById={botById}
              readOnly={readOnly}
              busyKey={busyKey}
              runGuarded={runGuarded}
              botsClient={botsClient}
              rejectingApprovalId={rejectingApprovalId}
              setRejectingApprovalId={setRejectingApprovalId}
              rejectTriggerRefs={rejectTriggerRefs}
              activeLang={activeLang}
              mountedRef={mountedRef}
              roomIdRef={roomIdRef}
            />
            {sendFailure && <RoomSendRecovery
              key={sendFailure.requestId}
              failure={sendFailure}
              t={t}
              busy={activeRequestId === sendFailure.requestId}
              readOnly={readOnly || sending}
              onRetry={() => void handleSend(sendFailure.requestId)}
              onDismiss={() => botsClient.dismissRoomSendFailure(room.id, sendFailure.requestId)}
            />}
            <MentionInput
              inputRef={mentionInputRef}
              value={draft}
              onChange={value => botsClient?.setRoomDraft?.(room.id, value)}
              onSend={() => void handleSend()}
              onStop={() => void runGuarded('stop:all', () => botsClient.stopGroup(room.id, {}))}
              members={memberBots}
              disabled={readOnly}
              sending={sending}
              stopping={busyKey === 'stop:all'}
              stopDisabled={busyKey !== undefined}
              running={activeSpeakers.length > 0}
              readOnly={readOnly}
              placeholder={t('groupInputPlaceholder')}
              leadingExtra={
                <GroupReplyPicker
                  key={room.id}
                  value={draft}
                  members={memberBots}
                  replyMode={room.mode ?? 'everyone'}
                  adminId={room.admin}
                  readOnly={readOnly}
                  t={t}
                  onSelectTarget={handleReplyToMember}
                />
              }
              t={t}
            />
          </div>
        </>
      })()}
    </div>

    <GroupDrawer
      open={drawerOpen}
      activeTab={drawerTab}
      onTabChange={setDrawerTab}
      onClose={() => setDrawerOpen(false)}
      room={room}
      bots={bots}
      sections={sections}
      envProfiles={snapshot?.envProfiles ?? []}
      delegations={roomDelegations}
      readOnly={readOnly}
      prefs={snapshot?.prefs}
      botsClient={botsClient}
      readCatalogs={readCatalogs}
      openSession={openSession}
      t={t}
      onRoomDeleted={() => {
        const remaining = rooms.filter(r => r.id !== room.id)
        if (remaining.length === 0) closeRoom?.()
      }}
    />
  </div>
}
