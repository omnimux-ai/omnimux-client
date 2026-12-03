import { defineTool } from '@deepseek-ai/dsh-tools'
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
    const rawContent = event.data?.message?.content ?? event.data?.message ?? event.content ?? event.text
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

    if (Number.isInteger(args.around)) {
      const center = rows.findIndex(r => r.seq === args.around)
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
    description: 'Search or inspect your own private 1v1 conversation history or a joined group transcript across turns.',
    parameters: {
      query: { type: 'string', description: 'Optional keyword search across messages.' },
      around: { type: 'integer', description: 'Optional sequence number to center results around.' },
      part: { type: 'string', description: 'Optional section or conversation part tag.' },
      call_id: { type: 'string', description: 'Filter messages associated with a specific call ID.' },
      offset: { type: 'integer', description: 'Number of recent entries to skip backwards.' },
      group: { type: 'string', description: 'Optional joined group ID or name to inspect instead of 1v1 chat.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const caller = resolveCaller(context?.agent)
      if (!caller) {
        throw new BotError('forbidden', 'omnimux_bot_read_own_chat can only run from a Bot session.')
      }
      const bot = caller.bot

      if (typeof args?.group === 'string' && args.group.trim()) {
        const groups = getGroups?.()
        const room = groups?.pickRoom?.(args.group)
        if (!room) {
          throw new BotError('not-found', `Group "${args.group}" does not exist.`)
        }
        if (!isMain?.(bot.id) && !room.members?.includes(bot.id)) {
          throw new BotError('forbidden', `Bot "${bot.name}" is not a member of group "${room.name}".`)
        }
        const history = groups.readRoomHistory(room.id, {
          seq: Number.isInteger(args.around) ? args.around : undefined,
          query: args.query,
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
    const off = ctx.tools.register(readOwnChatTool, {
      when: ({ agent }) => Boolean(resolveCaller(agent)),
    })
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
