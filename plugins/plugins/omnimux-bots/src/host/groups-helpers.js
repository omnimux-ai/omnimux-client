import { randomUUID } from 'node:crypto'
import { MAX_EXTRA_DIRS } from '../protocol.js'
import { parseReplies } from '../vendor/group-replies.js'
import { mentionSpans } from '../vendor/mentions.js'
import { sliceSafe } from './delivery.js'
import { checkDirectoryOverlap, cleanExtraDirs, cleanWorkDir } from './folders.js'
import { ROOM_LOG_CACHE_MAX } from './ledger.js'
import { canonicalDir } from './scheduler.js'
import { BotError } from './state.js'
import { workspaceDirectoryOf } from './sessions.js'

const promptHistoryCache = new WeakMap()

function getPromptHistoryIndex(history) {
  const cached = promptHistoryCache.get(history)
  const canResume = cached !== undefined
    && history.length >= cached.len
    && (cached.len === 0 || (history[0] === cached.first && history[cached.len - 1] === cached.last))
  if (canResume && history.length === cached.len) return cached
  const index = canResume
    ? cached
    : {
        len: 0,
        first: undefined,
        last: undefined,
        ascending: true,
        lastSeq: -Infinity,
        openingPosts: [],
      }
  for (let i = index.len; i < history.length; i += 1) {
    const row = history[i]
    const seq = row?.seq
    if (!Number.isInteger(seq) || seq <= index.lastSeq) {
      index.ascending = false
    } else {
      index.lastSeq = seq
    }
    if (row?.openingPost) {
      index.openingPosts.push(Object.freeze({ seq, row, idx: i }))
    }
  }
  index.len = history.length
  index.first = history[0]
  index.last = history[history.length - 1]
  if (!canResume) promptHistoryCache.set(history, index)
  return index
}

function lowerBoundSeq(rows, minExclusive) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if ((rows[mid]?.seq ?? 0) > minExclusive) hi = mid
    else lo = mid + 1
  }
  return lo
}

export const MIN_GROUP_MEMBERS = 2
export const MAX_GROUP_MEMBERS = 12
export const MAX_NOTICE_CHARS = 2000
export const MAX_ROOM_NAME_CHARS = 80
export { ROOM_LOG_CACHE_MAX }
export const ROOM_WORK_GRACE_MS = 15_000
export const MAX_ROOM_FILES = 24
export const DEFAULT_READ_LIMIT = 40
export const MAX_READ_LIMIT = 200
export const PERMISSION_SET = new Set(['default', 'full', 'plan', 'review'])
export const TERMINAL_STATUSES = new Set(['done', 'failed', 'stopped'])

export const groupBook = roomId => `group-${roomId}`
// Replayed input can acquire a new context without generating a new group row.
// Keep these IDs out of history, sequence numbers and invitation recovery.
export const relayContextBook = roomId => `relay-context-${roomId}`

export function trimString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function parseMentions(text, bots = []) {
  const spans = mentionSpans(text, bots ?? [])
  const seen = new Set()
  const found = []
  let all = false
  for (const span of spans) {
    if (span.all) {
      all = true
    } else if (span.bot && !seen.has(span.bot.id)) {
      seen.add(span.bot.id)
      found.push(span.bot)
    }
  }
  return { all, found, spans }
}

export function assertWritable(isReadOnly) {
  if (isReadOnly?.() === true) {
    throw new BotError('readonly', 'Bot storage is read-only.')
  }
}

const PASS_LINE_RE = /^[ \t]*(?:\*{1,3}|_{1,3})?\[PASS\](?:\*{1,3}|_{1,3})?[.!]?[ \t]*$/
const PASS_FENCE_OPEN_RE = /^([ \t]{0,3}|[ \t]*(?:(?:>[ \t]?)+|[-*+]|\d+[.)])[ \t]*)(\x60{3,}|~{3,})(.*)$/
const PASS_BLANK_RE = /^[ \t]*$/
const PASS_LIST_PREFIX_RE = /^([ \t]*(?:[-*+]|\d{1,9}[.)]))[ \t]+/
const PASS_BLOCKQUOTE_RE = /^[ \t]*(?:>[ \t]?)+/

function passColumnWidth(prefix) {
  let col = 0
  for (let i = 0; i < prefix.length; i += 1) {
    col += prefix.charCodeAt(i) === 9 ? 4 - (col % 4) : 1
  }
  return col
}

function classifyLinesForPass(lines) {
  const inCode = new Array(lines.length).fill(false)
  let fence = null
  let prevBlank = true
  let prevIndentedCode = false
  let listItemCol = 0

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i]
    const strippedQuote = rawLine.replace(PASS_BLOCKQUOTE_RE, '')
    const isBlank = PASS_BLANK_RE.test(strippedQuote)

    if (fence) {
      inCode[i] = true
      const closeRe = new RegExp(`^[ \\t]{0,3}(?:>[ \\t]?){0,${fence.quoteDepth}}\\${fence.char}{${fence.len},}[ \\t]*$`)
      if (closeRe.test(rawLine)) fence = null
      prevBlank = false
      prevIndentedCode = false
      continue
    }

    const fenceMatch = PASS_FENCE_OPEN_RE.exec(rawLine)
    if (fenceMatch) {
      const marker = fenceMatch[2]
      const info = fenceMatch[3] ?? ''
      if (!(marker[0] === '`' && info.includes('`'))) {
        inCode[i] = true
        fence = {
          char: marker[0],
          len: marker.length,
          quoteDepth: (fenceMatch[1].match(/>/g) ?? []).length,
        }
        prevBlank = false
        prevIndentedCode = false
        continue
      }
    }

    if (!isBlank) {
      const listMatch = PASS_LIST_PREFIX_RE.exec(strippedQuote)
      const indent = passColumnWidth(/^[ \t]*/.exec(strippedQuote)[0])
      if (listMatch && !prevIndentedCode) {
        const markerEnd = passColumnWidth(listMatch[1])
        const fullEnd = passColumnWidth(listMatch[0])
        listItemCol = fullEnd - markerEnd > 4 ? markerEnd + 1 : fullEnd
        prevBlank = false
        prevIndentedCode = false
        continue
      }
      if (indent < listItemCol) listItemCol = 0
      const codeThreshold = listItemCol + 4
      if (indent >= codeThreshold && (prevBlank || prevIndentedCode)) {
        inCode[i] = true
        prevBlank = false
        prevIndentedCode = true
        continue
      }
    }

    prevBlank = isBlank
    prevIndentedCode = false
  }
  return inCode
}

function stripTrailingPassMarker(raw) {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  const inCode = classifyLinesForPass(lines)

  let end = lines.length - 1
  while (end >= 0 && PASS_BLANK_RE.test(lines[end])) end -= 1
  if (end < 0) return { text: '', passed: true }

  let strippedAny = false
  while (end >= 0) {
    if (PASS_BLANK_RE.test(lines[end])) {
      if (!strippedAny) break
      end -= 1
      continue
    }
    if (!inCode[end] && PASS_LINE_RE.test(lines[end])) {
      const line = lines[end].trim()
      // Never strip a marker that closes an unmatched emphasis span earlier in the text.
      const earlier = lines.slice(0, end).join('\n')
      const strippedPunct = line.replace(/[.!]$/, '')
      const openDressing = /^(\*{1,3}|_{1,3})\[PASS\]/.exec(strippedPunct)?.[1] ?? ''
      const closeDressing = /\[PASS\](\*{1,3}|_{1,3})$/.exec(strippedPunct)?.[1] ?? ''
      if (closeDressing.length > openDressing.length && earlier.includes(closeDressing[0])) break
      strippedAny = true
      end -= 1
      continue
    }
    break
  }

  if (!strippedAny) return { text: raw.trim(), passed: false }
  const remaining = lines.slice(0, end + 1).join('\n').trim()
  return remaining ? { text: remaining, passed: false } : { text: '', passed: true }
}

export function parseBotText(text) {
  const raw = typeof text === 'string' ? text : ''
  const trimmed = raw.trim()
  if (!trimmed) return { text: '', passed: true }
  if (trimmed === '[PASS]' || trimmed === 'PASS') return { text: '', passed: true }
  const { replies } = parseReplies(trimmed)
  if (Array.isArray(replies) && replies.length > 0) {
    const joined = replies
      .map(r => (typeof r?.text === 'string' ? r.text.trim() : ''))
      .filter(Boolean)
      .join('\n')
    if (joined) return { text: joined, passed: false }
  }
  return stripTrailingPassMarker(trimmed)
}

export function isUnsupportedMediaError(errOrMsg) {
  const code = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg?.code ?? errOrMsg?.details?.reason ?? '')
  const msg = typeof errOrMsg === 'string' ? errOrMsg : (errOrMsg?.message ?? '')
  return code === 'session/attachment-invalid'
    || code === 'MODEL_DOES_NOT_SUPPORT_IMAGES'
    || code === 'UNSUPPORTED_CONTENT'
    || /MODEL_DOES_NOT_SUPPORT_IMAGES|UNSUPPORTED_CONTENT|does not support image|requires a vision model/i.test(String(msg))
}

export function errorTextOf(err, fallback = 'Turn failed') {
  if (typeof err === 'string') return err || fallback
  if (err && typeof err === 'object') {
    if (typeof err.message === 'string' && err.message) return err.message
    if (typeof err.code === 'string' && err.code) return err.code
  }
  return err ? String(err) : fallback
}

export const STOP_REASON_MAX = 200
export const PARTIAL_PREVIEW_MAX = 300

export function sanitizeSingleLine(raw, maxLen) {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${sliceSafe(cleaned, maxLen - 3)}...` : cleaned
}

export function classifyGroupStop({ stoppedByRequest = false, stoppedByJob = false, error } = {}) {
  const fullReason = errorTextOf(error, '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  const lower = fullReason.toLowerCase()
  let stopCause = 'unknown'
  if (stoppedByJob) {
    stopCause = 'timeout'
  } else if (stoppedByRequest) {
    stopCause = 'user'
  } else if (lower.includes('timed out') || lower.includes('timeout')) {
    stopCause = 'timeout'
  } else if (lower.includes('user stopped') || lower.includes('group member stopped')) {
    stopCause = 'user'
  } else if (lower.includes('discarded from inbox')) {
    stopCause = 'inbox_discarded'
  } else if (lower.includes('cancel') || lower.includes('abort') || lower.includes('upstream')) {
    stopCause = 'upstream_cancelled'
  }
  const stopReason = sanitizeSingleLine(fullReason, STOP_REASON_MAX) || (
    stopCause === 'timeout' ? 'Timed out waiting for completion'
      : stopCause === 'inbox_discarded' ? 'Discarded from inbox'
        : stopCause === 'user' ? 'Stopped by request'
          : stopCause === 'upstream_cancelled' ? 'Cancelled upstream'
            : 'Stopped before finishing'
  )
  return { stopCause, stopReason }
}

export function normalizeRoomFiles(rawFiles) {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) return []
  const out = []
  for (const item of rawFiles.slice(0, MAX_ROOM_FILES)) {
    if (!item || typeof item !== 'object') continue
    const kind = item.kind === 'image' || item.type === 'image' ? 'image' : 'file'
    const rawName = trimString(item.name ?? item.attachment?.name ?? item.label ?? '')
    const name = rawName ? rawName.slice(0, 180) : (kind === 'image' ? 'image' : 'attachment')
    const mimeType = trimString(item.mimeType ?? item.mediaType ?? item.attachment?.mediaType ?? item.attachment?.mimeType ?? '').slice(0, 120)
    const sizeRaw = item.size ?? item.attachment?.size
    const size = Number.isFinite(sizeRaw) && sizeRaw >= 0 ? Math.trunc(sizeRaw) : undefined
    const attachmentId = trimString(item.attachmentId ?? item.attachment?.id ?? item.attachment?.attachmentId ?? '').slice(0, 180)
    const source = trimString(item.source ?? '').slice(0, 40)
    out.push({
      kind,
      name,
      ...(mimeType ? { mimeType } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(attachmentId ? { attachmentId } : {}),
      ...(source ? { source } : {}),
    })
  }
  return out
}

export function pickRoom(ref, stateObj) {
  const rooms = Object.values(stateObj?.rooms ?? {})
  if (rooms.length === 0) return undefined
  const trimmed = trimString(ref)
  if (!trimmed) return undefined
  if (stateObj?.rooms?.[trimmed]) return stateObj.rooms[trimmed]
  const exact = rooms.find(room => room.name === trimmed)
  if (exact) return exact
  const folded = trimmed.toLowerCase()
  return rooms.find(room => trimString(room.name).toLowerCase() === folded)
}

export function resolveMemberBot(stateObj, ref) {
  const trimmed = trimString(ref)
  if (!trimmed) return undefined
  if (stateObj?.bots?.[trimmed]) return stateObj.bots[trimmed]
  return Object.values(stateObj?.bots ?? {}).find(b => b.name === trimmed || trimString(b.name).toLowerCase() === trimmed.toLowerCase())
}

export function validateRoomName(name, stateObj, ignoreRoomId) {
  const trimmed = trimString(name)
  if (!trimmed) throw new BotError('invalid', 'Group name is required.')
  if (trimmed.length > MAX_ROOM_NAME_CHARS) {
    throw new BotError('invalid', `Group name must be at most ${MAX_ROOM_NAME_CHARS} characters.`)
  }
  const lower = trimmed.toLowerCase()
  for (const room of Object.values(stateObj?.rooms ?? {})) {
    if (room.id === ignoreRoomId) continue
    if (trimString(room.name).toLowerCase() === lower) {
      throw new BotError('conflict', `Group "${trimmed}" already exists.`)
    }
  }
  return trimmed
}

export function autoRoomName(memberIds, stateObj) {
  const base = memberIds
    .map(id => stateObj?.bots?.[id]?.name)
    .filter(Boolean)
    .slice(0, 3)
    .join(', ')
    .slice(0, MAX_ROOM_NAME_CHARS) || 'Group'
  const taken = new Set(Object.values(stateObj?.rooms ?? {}).map(r => trimString(r.name).toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base} ${n}`.slice(0, MAX_ROOM_NAME_CHARS)
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${base} ${randomUUID().slice(0, 4)}`.slice(0, MAX_ROOM_NAME_CHARS)
}

export function validateReplyMode(mode) {
  const normalized = trimString(mode || 'admin')
  if (normalized !== 'admin' && normalized !== 'everyone') {
    throw new BotError('invalid', `reply_mode must be "admin" or "everyone" (got "${mode}").`)
  }
  return normalized
}

export function validateNotice(notice) {
  if (notice === undefined || notice === null) return ''
  if (typeof notice !== 'string') throw new BotError('invalid', 'notice must be a string.')
  const trimmed = notice.trim()
  if (trimmed.length > MAX_NOTICE_CHARS) {
    throw new BotError('invalid', `Group notice must be at most ${MAX_NOTICE_CHARS} characters.`)
  }
  return trimmed
}

export function effectiveRootsForMember(room, bot) {
  const seen = new Set()
  const out = []
  for (const dir of [room?.workDir, ...(room?.extraDirs ?? []), ...(bot?.extraDirs ?? [])]) {
    const clean = canonicalDir(dir)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(dir)
  }
  return out
}

export function effectiveRoomRoots(room) {
  const seen = new Set()
  const out = []
  for (const dir of [room?.workDir, ...(room?.extraDirs ?? [])]) {
    const clean = canonicalDir(dir)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(dir)
  }
  return out
}

export function createGroupValidators({
  ctx,
  getState,
  privacy,
  runtimeConfig,
  ledger,
  getTeamDir,
  getDataRoots,
} = {}) {
  function validateMembers(memberRefs, stateObj) {
    if (!Array.isArray(memberRefs)) {
      throw new BotError('invalid', 'Group members must be an array of Bot ids or names.')
    }
    const ids = []
    const seen = new Set()
    for (const ref of memberRefs) {
      const bot = resolveMemberBot(stateObj, ref)
      if (!bot) {
        throw new BotError('not-found', `Bot "${String(ref ?? '')}" was not found.`)
      }
      if (bot.private) {
        throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
      }
      if (!seen.has(bot.id)) {
        seen.add(bot.id)
        ids.push(bot.id)
      }
    }
    if (ids.length < MIN_GROUP_MEMBERS || ids.length > MAX_GROUP_MEMBERS) {
      throw new BotError('invalid', `Group must have between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} members (got ${ids.length}).`)
    }
    privacy?.checkNoPrivate?.(ids)
    return ids
  }

  function validatePermission(permission, { actor } = {}) {
    if (permission !== undefined && actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    if (permission === undefined || permission === null || permission === '' || trimString(permission) === 'default') {
      return 'default'
    }
    const clean = trimString(permission)
    if (typeof runtimeConfig?.validatePermissionPreset === 'function' && ctx.get?.('permissionPresets')) {
      return runtimeConfig.validatePermissionPreset(clean, { actor }) ?? 'default'
    }
    if (!PERMISSION_SET.has(clean)) {
      throw new BotError('invalid', `permission must be one of ${[...PERMISSION_SET].join(', ')}.`)
    }
    return clean
  }

  async function resolveRoomWorkDirs(workDirInput, extraDirsInput, stateObj = getState()) {
    const dirOpts = { teamDir: getTeamDir?.(), dataRoots: getDataRoots?.() }
    const workDir = await cleanWorkDir(workDirInput, dirOpts)
    const extraDirs = await cleanExtraDirs(extraDirsInput, dirOpts)
    if (extraDirs.length > MAX_EXTRA_DIRS) {
      throw new BotError('invalid', `Group can attach at most ${MAX_EXTRA_DIRS} extra directories.`)
    }
    const resolveWorkspacePath = id => workspaceDirectoryOf(ctx, id)
    if (workDir) {
      await checkDirectoryOverlap({
        dir: workDir,
        isPrivate: false,
        teamDir: getTeamDir?.(),
        bots: stateObj?.bots ?? {},
        rooms: stateObj?.rooms ?? {},
        privateArchives: stateObj?.privateArchives ?? [],
        resolveWorkspacePath,
      })
    }
    for (const dir of extraDirs) {
      await checkDirectoryOverlap({
        dir,
        isPrivate: false,
        teamDir: getTeamDir?.(),
        bots: stateObj?.bots ?? {},
        rooms: stateObj?.rooms ?? {},
        privateArchives: stateObj?.privateArchives ?? [],
        resolveWorkspacePath,
      })
    }
    return { workDir, extraDirs }
  }

  function resolveRoomTargetLocation(room, stateObj = getState()) {
    if (room?.workDir) return { cwd: room.workDir }
    const memberBots = (room?.members ?? []).map(id => stateObj?.bots?.[id]).filter(Boolean)
    const adminBot = room?.admin ? stateObj?.bots?.[room.admin] : undefined
    const mainBots = (stateObj?.mainBotIds ?? []).map(id => stateObj?.bots?.[id]).filter(Boolean)
    const ordered = [...(adminBot ? [adminBot] : []), ...memberBots, ...mainBots]
    for (const b of ordered) {
      if (!b || b.private === true) continue
      if (b.workDir) return { cwd: b.workDir }
      if (b.workspaceId) return { workspaceId: b.workspaceId }
    }
    const teamDir = getTeamDir?.()
    if (teamDir) return { cwd: teamDir }
    return {}
  }

  function roomBySessionId(sessionId) {
    const clean = trimString(sessionId)
    if (!clean) return undefined
    for (const room of Object.values(getState()?.rooms ?? {})) {
      if (room?.sessionId === clean) return room
    }
    return undefined
  }

  function roomSessionForMemberSession(memberSessionId) {
    const clean = trimString(memberSessionId)
    if (!clean) return undefined
    for (const room of Object.values(getState()?.rooms ?? {})) {
      if (!room?.sessionId) continue
      if (room.sessionId === clean) return room.sessionId
      if (Array.isArray(room.parts) && room.parts.some(part => part?.sessionId === clean)) return room.sessionId
      const sessionsMap = room.sessions ?? {}
      if (Object.values(sessionsMap).includes(clean)) return room.sessionId
      const segmentsMap = room.segments ?? {}
      for (const segList of Object.values(segmentsMap)) {
        if (Array.isArray(segList) && segList.some(seg => seg?.sessionId === clean)) return room.sessionId
      }
    }
    return undefined
  }

  function resolveGroupSession(sessionId) {
    const clean = trimString(sessionId)
    if (!clean) return undefined
    const stateObj = getState()
    for (const room of Object.values(stateObj?.rooms ?? {})) {
      if (!room) continue
      if (room.sessionId === clean) {
        return { sessionId: clean, botId: null, roomId: room.id, roomName: room.name ?? null, roomSessionId: room.sessionId }
      }
      if (Array.isArray(room.parts) && room.parts.some(part => part?.sessionId === clean)) {
        return { sessionId: clean, botId: null, roomId: room.id, roomName: room.name ?? null, roomSessionId: room.sessionId ?? null }
      }
      for (const [botId, sid] of Object.entries(room.sessions ?? {})) {
        if (sid === clean) {
          return { sessionId: clean, botId, roomId: room.id, roomName: room.name ?? null, roomSessionId: room.sessionId ?? null }
        }
      }
      for (const [botId, segList] of Object.entries(room.segments ?? {})) {
        if (Array.isArray(segList) && segList.some(seg => seg?.sessionId === clean)) {
          return { sessionId: clean, botId, roomId: room.id, roomName: room.name ?? null, roomSessionId: room.sessionId ?? null }
        }
      }
    }
    const byId = stateObj?.rooms?.[clean]
    if (byId) {
      return { sessionId: clean, botId: null, roomId: byId.id, roomName: byId.name ?? null, roomSessionId: byId.sessionId ?? null }
    }
    return undefined
  }

  function buildMemberPrompt(room, bot, { triggerText, senderLabel, routeKind, callId, callerName, files, extraContextTexts, throughSeq } = {}) {
    const stateObj = getState()
    const lastSeen = Number.isInteger(room.seen?.[bot.id]) ? room.seen[bot.id] : 0
    const allRows = ledger?.records?.(groupBook(room.id))
    const history = Array.isArray(allRows) && allRows.length > 0 ? allRows : (room.log ?? [])
    // Ordered speakers may read earlier replies, never the next invitation.
    let nextPost
    let rows
    if (history.length > 0) {
      const index = getPromptHistoryIndex(history)
      if (index.ascending) {
        if (throughSeq !== undefined && index.openingPosts.length > 0) {
          const hit = lowerBoundSeq(index.openingPosts, throughSeq)
          nextPost = index.openingPosts[hit]
        }
        const start = lowerBoundSeq(history, lastSeen)
        const end = nextPost ? nextPost.idx : history.length
        rows = start < end ? history.slice(Math.max(start, end - 30), end) : []
      } else {
        const nextRow = throughSeq === undefined ? undefined : history.find(r => r.seq > throughSeq && r.openingPost)
        rows = history.filter(r => (r.seq ?? 0) > lastSeen && (!nextRow || r.seq < nextRow.seq)).slice(-30)
      }
    } else {
      rows = []
    }

    const blocks = []
    if (room.notice) {
      blocks.push(`<group_notice>\n${room.notice}\n</group_notice>`)
    }
    if (room.goal) {
      const g = room.goal
      blocks.push(`<group_goal status="${g.status}">\nTitle: ${g.title ?? ''}\nObjective: ${g.objective ?? g.goal ?? ''}\n</group_goal>`)
    }
    const membersList = (room.members ?? [])
      .map(id => {
        const member = stateObj.bots?.[id]
        if (!member) return id
        return `${member.name}${id === room.admin ? ' [admin]' : ''}`
      })
      .join(', ')
    blocks.push(`<group_context room="${room.name}" members="${membersList}" reply_mode="${room.mode ?? 'admin'}" />`)

    if (rows.length > 0) {
      const transcript = rows
        .map((r) => {
          const attSuffix = Array.isArray(r.files) && r.files.length > 0
            ? ` [attachments: ${r.files.map(f => f?.name || f?.kind || 'file').join(', ')}]`
            : ''
          return `[#${r.seq} ${r.fromName ?? r.from ?? 'system'}${r.route?.kind ? ` (${r.route.kind})` : ''}]: ${r.text ?? ''}${attSuffix}`
        })
        .join('\n')
      blocks.push(`<group_updates>\n${transcript}\n</group_updates>`)
    }

    const cleanExtraContexts = Array.isArray(extraContextTexts)
      ? extraContextTexts.map(s => trimString(s)).filter(Boolean)
      : []
    if (cleanExtraContexts.length > 0) {
      blocks.push(`<group_attachments_context>\n${cleanExtraContexts.join('\n\n')}\n</group_attachments_context>`)
    }

    const attachmentNames = normalizeRoomFiles(files).map(f => f.name).filter(Boolean)
    const effectiveTriggerText = trimString(triggerText)
      || (attachmentNames.length > 0 ? `[Attached: ${attachmentNames.join(', ')}]` : '')

    if (routeKind === 'call') {
      blocks.push(
        `Delegation call ${callId ?? ''} from ${callerName ?? senderLabel ?? 'teammate'} in group "${room.name}":\n${effectiveTriggerText}\n`
        + 'Reply directly with your findings or result to settle this delegation.',
      )
    } else if (routeKind === 'result') {
      blocks.push(triggerText ?? 'Synthesize the delegation results and respond to the group.')
    } else if (routeKind === 'goal') {
      blocks.push(triggerText ?? 'Continue advancing the group goal.')
    } else {
      blocks.push(
        `${senderLabel ?? 'User'} in group "${room.name}" invited you to respond:\n${effectiveTriggerText}\n`
        + 'If you have nothing to add, reply strictly with [PASS].',
      )
    }

    return {
      text: blocks.join('\n\n'),
      latestSeq: rows.length > 0 ? rows.at(-1).seq : (throughSeq ?? room.seq ?? lastSeen),
    }
  }

  return {
    validateMembers,
    validatePermission,
    resolveRoomWorkDirs,
    resolveRoomTargetLocation,
    roomBySessionId,
    roomSessionForMemberSession,
    resolveGroupSession,
    buildMemberPrompt,
  }
}
