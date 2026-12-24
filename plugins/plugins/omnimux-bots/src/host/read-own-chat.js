import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { readSessionEvidence, textOf } from './delivery.js'
import { BotError } from './state.js'

const MAX_ITEMS = 40
const MAX_PAGES = 20

function normalizeEvents(events = []) {
  const rows = []
  let idx = 0
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const type = event.type ?? event.kind
    if (type !== 'user/message' && type !== 'assistant/message' && type !== 'message') continue
    const role = type === 'user/message' ? 'user' : (type === 'assistant/message' ? 'assistant' : (event.role ?? 'assistant'))
    const rawContent = event.data?.message?.content ?? event.data?.message ?? event.data?.content ?? event.content ?? event.text
    const text = textOf(rawContent).trim()
    if (!text) continue
    idx += 1
    rows.push({
      seq: Number.isInteger(event.seq) ? event.seq : idx,
      role,
      text,
      ts: event.ts ?? event.createdAt ?? null,
      ...(event.callId ? { callId: event.callId } : {}),
    })
  }
  return rows
}

async function readPagedSessionEvents(ctx, sessionId) {
  if (typeof ctx.sessionController?.page !== 'function') return []
  const pages = []
  let beforeSeq
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await ctx.sessionController.page({
      sessionId,
      address: { kind: 'session', sessionId },
      ...(beforeSeq !== undefined ? { beforeSeq } : {}),
      limit: 200,
      maxMessages: 200,
    })
    const events = (page?.records ?? []).map(r => r?.event ?? r).filter(Boolean)
    if (events.length > 0) pages.push(events)
    if (!page?.hasMore || events.length === 0) break
    beforeSeq = events[0].seq
  }
  return pages.reverse().flat()
}

export function createReadOwnChatService(ctx, {
  ownerOf,
  botOf,
  isMain,
  getGroups,
  getChatIndex,
  getParts,
  ledger,
} = {}) {
  const resolveCaller = (agent) => {
    const id = agent?.id ?? agent?.sessionId ?? agent?.session?.id
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const live = ctx.agents?.get?.(id)
    if (live && live !== agent) return undefined
    return { sessionId: id, owner, bot: owner.bot }
  }

  async function readPrivateChat(bot, args = {}) {
    const targetSessionId = bot?.sessionId
    if (!targetSessionId) {
      return { ok: true, botId: bot?.id, rows: [], total: 0, source: 'none' }
    }

    let source = 'live'
    let rawEvents = []
    const evidence = await readSessionEvidence(ctx, targetSessionId)
    if (evidence.status === 'ok' && evidence.events.length > 0) {
      rawEvents = evidence.events
    } else if (typeof ctx.sessionController?.page === 'function') {
      source = 'page'
      rawEvents = await readPagedSessionEvents(ctx, targetSessionId).catch(() => [])
    }

    let rows = normalizeEvents(rawEvents)
    if (rows.length === 0 && ledger) {
      const pairRows = ledger.records?.(`pair-${bot.id}`)
      if (Array.isArray(pairRows) && pairRows.length > 0) {
        source = 'ledger'
        rows = pairRows.map((r, i) => ({
          seq: Number.isInteger(r.seq) ? r.seq : i + 1,
          role: r.role ?? r.from ?? 'message',
          text: String(r.text ?? ''),
          ts: r.ts ?? null,
          ...(r.callId ? { callId: r.callId } : {}),
        }))
      }
    }

    if (typeof args.call_id === 'string' && args.call_id.trim()) {
      const needle = args.call_id.trim()
      rows = rows.filter(r => r.callId === needle || r.text.includes(needle))
    }

    if (typeof args.query === 'string' && args.query.trim()) {
      const terms = args.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
      const matches = rows.filter(r => {
        const hay = r.text.toLowerCase()
        return terms.every(t => hay.includes(t))
      })
      const sliced = matches.slice(-MAX_ITEMS)
      return {
        ok: true,
        botId: bot.id,
        source,
        query: args.query.trim(),
        total: matches.length,
        rows: sliced,
      }
    }

    const aroundSeq = Number.isInteger(args.around)
      ? args.around
      : (typeof args.around === 'string' && /^#?(\d+)$/.test(args.around.trim())
          ? Number(args.around.trim().replace(/^#/, ''))
          : undefined)
    if (aroundSeq !== undefined) {
      const center = rows.findIndex(r => r.seq === aroundSeq)
      if (center === -1) {
        return { ok: true, botId: bot.id, source, total: rows.length, rows: [] }
      }
      const start = Math.max(0, center - Math.floor(MAX_ITEMS / 2))
      return {
        ok: true,
        botId: bot.id,
        source,
        total: rows.length,
        rows: rows.slice(start, start + MAX_ITEMS),
      }
    }

    const offset = Number.isInteger(args.offset) ? Math.max(0, args.offset) : 0
    const slice = offset > 0
      ? rows.slice(Math.max(0, rows.length - MAX_ITEMS - offset), Math.max(0, rows.length - offset))
      : rows.slice(-MAX_ITEMS)
    return {
      ok: true,
      botId: bot.id,
      source,
      total: rows.length,
      part: args.part ?? null,
      offset,
      rows: slice,
    }
  }

  const readOwnChatTool = defineTool({
    name: 'omnimux_bot_read_own_chat',
    description: 'Search your own 1v1 chat or joined group parts across segments, open a [part N #seq] anchor, read a part closing handoff note, or recall a tool call_id output.',
    parameters: {
      query: { type: 'string', description: 'Optional keywords separated by spaces to search across all parts.' },
      around: { type: 'string', description: 'Optional anchor such as "part 2 #1234" or "#1234" to inspect surrounding messages in full.' },
      part: { type: 'integer', description: 'Optional 1-based part number to read its closing handoff note.' },
      call_id: { type: 'string', description: 'Recall the full saved output of an earlier tool call by call_id.' },
      offset: { type: 'integer', description: 'Optional character offset when paginating a long tool output via call_id.' },
      group: { type: 'string', description: 'Optional group id or name to inspect instead of 1v1 chat.' },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args = {}, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) {
        throw new BotError('forbidden', 'omnimux_bot_read_own_chat can only run from a Bot session.')
      }
      const bot = caller.bot
      const groups = getGroups?.()
      const chatIndex = getChatIndex?.()
      const partsSvc = getParts?.()

      const query = String(args.query ?? '').trim().slice(0, 80)
      const aroundRaw = args.around !== undefined && args.around !== null ? String(args.around).trim().slice(0, 40) : ''
      const around = /^\d+$/.test(aroundRaw) ? `#${aroundRaw}` : aroundRaw
      const callId = String(args.call_id ?? '').trim().slice(0, 120)
      const partNumber = Number.isInteger(args.part)
        ? args.part
        : (typeof args.part === 'string' && /^\d+$/.test(args.part.trim()) ? Number(args.part.trim()) : undefined)
      const groupRef = args.group !== undefined && args.group !== null ? String(args.group).trim() : ''

      let targetRoom
      if (groupRef !== '') {
        const room = groups?.pickRoom?.(groupRef)
        if (!room) {
          throw new BotError('not-found', `Group "${groupRef}" does not exist.`)
        }
        if (!isMain?.(bot.id) && !room.members?.includes(bot.id)) {
          throw new BotError('forbidden', `Bot "${bot.name}" is not a member of group "${room.name}".`)
        }
        targetRoom = room
      }

      const targetRoomId = targetRoom?.id
      const callerRoom = caller.owner?.groupMember ? caller.owner.room : undefined

      if (callerRoom !== undefined && targetRoomId !== callerRoom.id) {
        const lookupText = callId !== '' ? `call ${callId}`
          : query !== '' ? query
            : around !== '' ? `around ${around}`
              : partNumber !== undefined ? `part ${partNumber}` : ''
        try {
          await groups?.logRoomRow?.(callerRoom.id, {
            from: bot.id,
            fromName: bot.name,
            who: bot.name,
            botId: bot.id,
            kind: 'lookup',
            text: lookupText,
            route: { kind: 'visible' },
          })
        } catch { /* non-fatal room lookup log */ }
      }

      if (targetRoom !== undefined && !targetRoom.members?.includes(bot.id)) {
        // Main Bot reading a group it is not a member of falls back to room history.
        const history = groups.readRoomHistory(targetRoom.id, {
          seq: /^\d+$/.test(aroundRaw) ? Number(aroundRaw) : undefined,
          query: query || undefined,
          limit: MAX_ITEMS,
        })
        return JSON.stringify({ ok: true, scope: 'group', ...history })
      }

      const scopeLabel = targetRoom !== undefined ? `Your parts in group "${targetRoom.name}"` : 'Your own chat'
      const isTaskCaller = Boolean(caller.owner?.task)
      const askingSession = targetRoomId !== undefined
        ? (callerRoom?.id === targetRoomId ? caller.sessionId : undefined)
        : caller.sessionId
      const parts = targetRoomId !== undefined
        ? (partsSvc?.partsOf?.(bot.id, targetRoomId) ?? [])
        : (partsSvc?.partsOfThread?.(bot.id, askingSession) ?? [])
      const partsNote = parts.length > 1 && chatIndex
        ? `\n\n${scopeLabel} has ${parts.length} parts: ${chatIndex.partIndex(parts)}. Call omnimux_bot_read_own_chat with part N for the note that closed an earlier part, or with words to search all parts.`
        : ''

      if (chatIndex) {
        if (callId !== '') {
          const offset = Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0
          const recalled = await chatIndex.recallToolOutput(bot.id, callId, {
            askingId: askingSession,
            roomId: targetRoomId,
            around,
            offset,
          })
          if (!recalled?.found) {
            return `No saved tool output with call_id "${callId}" was found in ${scopeLabel.toLowerCase()}.${partsNote}`
          }
          const status = recalled.ok ? 'ok' : 'error'
          return `Tool output [${parts.length > 1 ? `part ${recalled.partNumber} ` : ''}#${recalled.seq} | ${chatIndex.clock(recalled.time)}] ${recalled.name} (${recalled.callId}, ${status}):\n${recalled.text}${partsNote}`
        }

        if (query === '' && around !== '') {
          const found = await chatIndex.aroundOwnChat(bot.id, around, askingSession, { roomId: targetRoomId })
          if (found.error) return `${found.error}${partsNote}`
          if (found.lines.length === 0) return `Nothing was said around ${around}.${partsNote}`
          const heading = found.exact ? `around ${around}` : `with no message at ${around}; the nearest ones`
          return `${scopeLabel} ${heading} (oldest first):\n${found.lines.join('\n')}${partsNote}`
        }

        if (query === '' && partNumber !== undefined) {
          const part = parts[partNumber - 1]
          if (!part) return `${scopeLabel} has no part ${partNumber}.${partsNote}`
          if (part.endedAt === undefined) {
            return part.sessionId === caller.sessionId
              ? `Part ${partNumber} is the current one; it is in your context.${partsNote}`
              : `Part ${partNumber} is still open and has no closing handoff note yet. Search it with query, or omit query for its latest messages.${partsNote}`
          }
          const note = partsSvc?.noteText?.(part) ?? part.note
          if (note === undefined && Number.isInteger(part.throughSeq)) {
            return `Part ${partNumber} of ${scopeLabel.toLowerCase()} (${chatIndex.clock(part.startedAt)} - ${chatIndex.clock(part.endedAt)}) has no closing handoff note. Search it with query, or omit query for its latest messages.${partsNote}`
          }
          return `Part ${partNumber} of ${scopeLabel.toLowerCase()} (${chatIndex.clock(part.startedAt)} - ${chatIndex.clock(part.endedAt)}). The handoff note that closed it:\n${note ?? '(none: the part ended on a context overflow)'}${partsNote}`
        }

        if (targetRoom === undefined) {
          if (query === '') {
            const lines = await chatIndex.latestOwnChat(bot.id, { askingId: askingSession })
            if (lines.length > 0 || isTaskCaller || chatIndex.hasIndexedSession(askingSession ?? bot.sessionId)) {
              return lines.length === 0 ? `${scopeLabel} is empty.${partsNote}` : `${scopeLabel} (oldest first):\n${lines.join('\n')}${partsNote}`
            }
          } else {
            const { lines, every } = await chatIndex.searchOwnChat(bot.id, query, { askingId: askingSession })
            if (lines.length > 0 || isTaskCaller || chatIndex.hasIndexedSession(askingSession ?? bot.sessionId)) {
              if (lines.length === 0) return `Nothing in ${scopeLabel.toLowerCase()} mentions "${query}".${partsNote}`
              const heading = every ? `messages mentioning "${query}"` : `no message has all of "${query}"; messages with the most of these words`
              return `${scopeLabel}, ${heading} (oldest first):\n${lines.join('\n')}${partsNote}`
            }
          }
        } else {
          if (query === '') {
            const lines = await chatIndex.latestOwnChat(bot.id, { askingId: askingSession, roomId: targetRoomId })
            if (lines.length > 0 || isTaskCaller || chatIndex.hasIndexedSession(askingSession ?? targetRoom.sessions?.[bot.id])) {
              return lines.length === 0 ? `${scopeLabel} is empty.${partsNote}` : `${scopeLabel} (oldest first):\n${lines.join('\n')}${partsNote}`
            }
          } else {
            const { lines, every } = await chatIndex.searchOwnChat(bot.id, query, { askingId: askingSession, roomId: targetRoomId })
            if (lines.length > 0 || isTaskCaller || chatIndex.hasIndexedSession(askingSession ?? targetRoom.sessions?.[bot.id])) {
              if (lines.length === 0) return `Nothing in ${scopeLabel.toLowerCase()} mentions "${query}".${partsNote}`
              const heading = every ? `messages mentioning "${query}"` : `no message has all of "${query}"; messages with the most of these words`
              return `${scopeLabel}, ${heading} (oldest first):\n${lines.join('\n')}${partsNote}`
            }
          }
        }
      }

      if (targetRoom !== undefined) {
        const history = groups.readRoomHistory(targetRoom.id, {
          seq: /^\d+$/.test(aroundRaw) ? Number(aroundRaw) : undefined,
          query: query || undefined,
          limit: MAX_ITEMS,
        })
        return JSON.stringify({ ok: true, scope: 'group', ...history })
      }

      const result = await readPrivateChat(bot, args)
      return JSON.stringify({ scope: 'private', ...result })
    },
  })

  const disposers = []
  if (typeof ctx.tools?.register === 'function') {
    const off = registerBotTool(ctx.tools, readOwnChatTool, ({ agent }) => Boolean(resolveCaller(agent)))
    if (typeof off === 'function') disposers.push(off)
  }

  return {
    readPrivateChat,
    tools: [readOwnChatTool],
    close() {
      for (const off of disposers.splice(0)) {
        try { off() } catch { /* ignore */ }
      }
    },
  }
}
