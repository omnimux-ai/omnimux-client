import { useMemo, useSyncExternalStore } from 'react'
import { Badge, Button } from 'dsh-ui-kit'
import { BotAvatar } from './avatar-art.jsx'
import { NS } from './locales.js'

export const BOT_TOOLVIEW_KEYS = Object.freeze([
  'omnimux_bot_create',
  'omnimux_bot_delegate',
  'omnimux_bot_start_task',
  'omnimux_bot_remember',
  'omnimux_bot_forget',
  'omnimux_bot_recall',
  'omnimux_bot_group_create',
  'omnimux_bot_group_post',
])

const EMPTY_SUB = () => () => {}
const EMPTY_SNAP = Object.freeze({ bots: [], rooms: [], tasks: [] })

function tryParseJson(raw) {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

function readResultText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(item => item && item.type === 'text' && typeof item.text === 'string')
    .map(item => item.text)
    .join('\n')
}

function clampPreview(text, limit = 160) {
  const normalized = String(text ?? '').replace(/\s+/gu, ' ').trim()
  if (!normalized) return ''
  return normalized.length > limit ? `${normalized.slice(0, limit - 3)}...` : normalized
}

export function parseBotToolBlock(props) {
  const block = props?.block
  const toolName = String(props?.toolName || block?.call?.name || block?.name || '')
  const rawArgs = block?.call?.args ?? block?.call?.arguments ?? block?.args ?? block?.arguments ?? block?.call?.argsRaw ?? block?.argsRaw
  const args = tryParseJson(rawArgs) ?? {}
  const resultText = readResultText(block?.content)
  const resultJson = tryParseJson(resultText)
  const phase = props?.phase === 'preparing' || props?.phase === 'start'
    ? 'running'
    : (props?.phase === 'error' || block?.isError === true || Boolean(block?.error) ? 'error' : 'done')

  return {
    toolName,
    args: args && typeof args === 'object' ? args : {},
    resultText,
    resultJson: resultJson && typeof resultJson === 'object' ? resultJson : undefined,
    phase,
  }
}

function phaseBadgeMeta(phase, t) {
  if (phase === 'running') return { variant: 'info', label: t('toolCardRunning') }
  if (phase === 'error') return { variant: 'error', label: t('toolCardFailed') }
  return { variant: 'success', label: t('toolCardDone') }
}

const CREATE_RECEIPT_ID_RE = /\(([^()\s]+)\)(?:\s+working\s+in\s+.*?)?\.\s*$/u
const START_TASK_RECEIPT_ID_RE = /^Started background task ".*"\s+\(([^()\s]+)\)\s+(?:with forked|in a fresh)/u

function parseBotToolReceiptId(toolName, resultJson, resultText) {
  if (toolName === 'omnimux_bot_create') {
    if (resultJson?.botId ?? resultJson?.id) return String(resultJson.botId ?? resultJson.id)
    const firstLine = String(resultText ?? '').trimStart().split(/\r?\n/, 1)[0].trim()
    const match = CREATE_RECEIPT_ID_RE.exec(firstLine)
    return match?.[1]
  }
  if (toolName === 'omnimux_bot_start_task') {
    if (resultJson?.taskId ?? resultJson?.id) return String(resultJson.taskId ?? resultJson.id)
    const match = START_TASK_RECEIPT_ID_RE.exec(String(resultText ?? '').trim())
    return match?.[1]
  }
  return undefined
}

function resolveScopeLabel(scope, t) {
  const s = String(scope ?? '').trim().toLowerCase()
  if (s === 'own' || s === 'personal' || s === 'private') return t('toolScopeOwn')
  if (s === 'team') return t('toolScopeTeam')
  if (s === 'group' || s === 'room') return t('toolScopeGroup')
  return String(scope)
}

export function BotToolView(props) {
  const { t, openSession, openRoom, botsClient: botsClientProp, hooks } = props
  const botsClient = botsClientProp ?? hooks?.bots
  const subscribe = botsClient?.subscribe ?? EMPTY_SUB
  const getSnapshot = botsClient?.getSnapshot ?? (() => EMPTY_SNAP)
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const bots = Array.isArray(snapshot?.bots) ? snapshot.bots : EMPTY_SNAP.bots
  const rooms = Array.isArray(snapshot?.rooms) ? snapshot.rooms : EMPTY_SNAP.rooms
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : EMPTY_SNAP.tasks

  const parsed = useMemo(() => parseBotToolBlock(props), [props])
  const { toolName, args, resultText, resultJson, phase } = parsed
  const statusMeta = phaseBadgeMeta(phase, t)
  const isError = phase === 'error'
  const rawBlockErr = props.block?.error
  const blockErrText = typeof rawBlockErr === 'string'
    ? rawBlockErr
    : (typeof rawBlockErr?.message === 'string' ? rawBlockErr.message : '')
  const errorMessage = isError ? clampPreview(resultText || blockErrText, 220) : ''

  if (toolName === 'omnimux_bot_create') {
    const botRef = phase === 'done' ? parseBotToolReceiptId(toolName, resultJson, resultText) : ''
    const botObj = phase !== 'done'
      ? undefined
      : ((botRef ? bots.find(b => b.id === botRef) : undefined)
        ?? (args.name ? bots.find(b => b.name === args.name) : undefined))
    const displayName = botObj?.name || args.name || t('toolCardCreateBot')
    const targetSessionId = phase === 'done' ? (resultJson?.sessionId || botObj?.sessionId) : undefined
    const desc = clampPreview(args.role || args.instructions || '')
    const fallbackBot = {
      id: String(botRef || args.name || 'new-bot'),
      name: displayName,
      color: args.color,
      ...(typeof args.avatar === 'string' && args.avatar.trim() !== '' ? { avatar: { shape: args.avatar.trim() } } : {}),
    }
    return <div className="omx-toolview-card" data-toolview={toolName}>
      <div className="omx-toolview-head">
        <div className="omx-toolview-title-group">
          <BotAvatar bot={botObj ?? fallbackBot} size={18} />
          <span className="omx-toolview-title">{displayName}</span>
          {statusMeta.label !== t('toolCardDone') && (
            <Badge size="sm" variant={statusMeta.variant}>{statusMeta.label}</Badge>
          )}
        </div>
        {targetSessionId && typeof openSession === 'function' && (
          <Button size="xs" variant="outline" onClick={() => openSession(targetSessionId)}>
            {t('toolCardOpenChat')}
          </Button>
        )}
      </div>
      {errorMessage ? <p className="omx-toolview-error" role="alert">{errorMessage}</p> : (desc && <p className="omx-toolview-body">{desc}</p>)}
    </div>
  }

  if (toolName === 'omnimux_bot_delegate') {
    const targetKey = String(resultJson?.botId ?? args.to ?? args.bot ?? args.bot_id ?? '')
    const targetBot = bots.find(b => b.id === targetKey || b.name === targetKey)
    const targetName = targetBot?.name || args.to || args.bot || ''
    const targetSessionId = !isError ? (resultJson?.sessionId || targetBot?.sessionId) : undefined
    const summary = clampPreview(args.goal || args.brief || args.message || args.prompt || resultText)
    return <div className="omx-toolview-card" data-toolview={toolName}>
      <div className="omx-toolview-head">
        <div className="omx-toolview-title-group">
          {targetBot && <BotAvatar bot={targetBot} size={16} />}
          <span className="omx-toolview-title">{t('toolCardDelegate')}</span>
          {targetName && <span className="omx-bot-caption">{targetName}</span>}
          {statusMeta.label !== t('toolCardDone') && (
            <Badge size="sm" variant={statusMeta.variant}>{statusMeta.label}</Badge>
          )}
        </div>
        {targetSessionId && typeof openSession === 'function' && (
          <Button size="xs" variant="outline" onClick={() => openSession(targetSessionId)}>
            {t('toolCardOpenChat')}
          </Button>
        )}
      </div>
      {errorMessage ? <p className="omx-toolview-error" role="alert">{errorMessage}</p> : (summary && <p className="omx-toolview-body">{summary}</p>)}
    </div>
  }

  if (toolName === 'omnimux_bot_start_task') {
    const taskId = phase === 'done' ? parseBotToolReceiptId(toolName, resultJson, resultText) : ''
    const allTasks = [...tasks, ...bots.flatMap(b => Array.isArray(b.tasks) ? b.tasks : [])]
    const matchedTask = phase !== 'done'
      ? undefined
      : ((taskId ? allTasks.find(tk => tk.id === taskId) : undefined)
        ?? (args.title ? [...allTasks].reverse().find(tk => tk.title === args.title) : undefined))
    const title = args.title || matchedTask?.title || t('toolCardStartTask')
    const targetSessionId = phase === 'done' ? (resultJson?.sessionId || matchedTask?.sessionId) : undefined
    const desc = clampPreview(args.brief || args.prompt || resultText)
    return <div className="omx-toolview-card" data-toolview={toolName}>
      <div className="omx-toolview-head">
        <div className="omx-toolview-title-group">
          <span className="omx-toolview-title">{title}</span>
          {statusMeta.label !== t('toolCardDone') && (
            <Badge size="sm" variant={statusMeta.variant}>{statusMeta.label}</Badge>
          )}
        </div>
        {targetSessionId && typeof openSession === 'function' && (
          <Button size="xs" variant="outline" onClick={() => openSession(targetSessionId)}>
            {t('toolCardOpenTask')}
          </Button>
        )}
      </div>
      {errorMessage ? <p className="omx-toolview-error" role="alert">{errorMessage}</p> : (desc && <p className="omx-toolview-body">{desc}</p>)}
    </div>
  }

  if (toolName === 'omnimux_bot_group_create' || toolName === 'omnimux_bot_group_post') {
    const isCreate = toolName === 'omnimux_bot_group_create'
    const roomRef = String(resultJson?.roomId ?? resultJson?.id ?? args.group ?? args.room ?? '')
    const roomObj = phase !== 'done' && isCreate
      ? undefined
      : rooms.find(r => r.id === roomRef || r.name === roomRef)
    const targetRoomId = phase === 'done' || (!isCreate && !isError) ? (roomObj?.id || resultJson?.roomId || resultJson?.id) : undefined
    const title = isCreate
      ? (args.name || roomObj?.name || t('toolCardGroupCreate'))
      : (roomObj?.name || t('toolCardGroupPost'))
    const memberCount = Array.isArray(roomObj?.members) ? roomObj.members.length : (Array.isArray(args.members) ? args.members.length : 0)
    const body = clampPreview(isCreate ? (args.notice || '') : (args.text || args.message || resultText))
    return <div className="omx-toolview-card" data-toolview={toolName}>
      <div className="omx-toolview-head">
        <div className="omx-toolview-title-group">
          <span className="omx-toolview-title">{title}</span>
          {isCreate && memberCount > 0 && <span className="omx-bot-caption">{t('toolCardMembers', { count: memberCount })}</span>}
          {statusMeta.label !== t('toolCardDone') && (
            <Badge size="sm" variant={statusMeta.variant}>{statusMeta.label}</Badge>
          )}
        </div>
        {targetRoomId && typeof openRoom === 'function' && (
          <Button size="xs" variant="outline" onClick={() => openRoom(targetRoomId)}>
            {t('toolCardOpenGroup')}
          </Button>
        )}
      </div>
      {errorMessage ? <p className="omx-toolview-error" role="alert">{errorMessage}</p> : (body && <p className="omx-toolview-body">{body}</p>)}
    </div>
  }

  const labelKey = toolName === 'omnimux_bot_remember'
    ? 'toolCardRemember'
    : (toolName === 'omnimux_bot_forget' ? 'toolCardForget' : 'toolCardRecall')
  const isRecall = toolName === 'omnimux_bot_recall'
  const queryChip = isRecall && args.query ? clampPreview(String(args.query), 48) : ''
  const memBody = isRecall && phase === 'done' && resultText
    ? clampPreview(resultText)
    : clampPreview(args.entry || args.text || args.query || args.match || resultText)
  return <div className="omx-toolview-card" data-toolview={toolName}>
    <div className="omx-toolview-head">
      <div className="omx-toolview-title-group">
        <span className="omx-toolview-title">{t(labelKey)}</span>
        {args.scope && <span className="omx-bot-caption">{resolveScopeLabel(args.scope, t)}</span>}
        {args.topic && <span className="omx-bot-caption">{String(args.topic)}</span>}
        {queryChip && phase === 'done' && resultText && <span className="omx-bot-caption">{queryChip}</span>}
        {statusMeta.label !== t('toolCardDone') && (
          <Badge size="sm" variant={statusMeta.variant}>{statusMeta.label}</Badge>
        )}
      </div>
    </div>
    {errorMessage ? <p className="omx-toolview-error" role="alert">{errorMessage}</p> : (memBody && <p className="omx-toolview-body">{memBody}</p>)}
  </div>
}

export function registerBotToolViews(ctx, { client, openSession, openRoom } = {}) {
  if (!ctx?.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
    return []
  }
  const disposers = []
  for (const key of BOT_TOOLVIEW_KEYS) {
    const stop = ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        {
          name: 'tool.call.toolview',
          key,
          id: key,
          locale: NS,
          inject: () => ({
            botsClient: client,
            hooks: client ? { bots: client } : undefined,
            openSession,
            openRoom,
          }),
        },
        BotToolView,
      ),
    )
    if (typeof stop === 'function') disposers.push(stop)
  }
  return disposers
}
