import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import {
  MAIN,
  MEMORY_LIMITS,
  REFUSED,
  TEAM_SHARED,
  bodySize,
  cleanDay,
  cleanEntry,
  cleanTopic,
} from '../vendor/memory-entries.js'
import { TEAM_SCOPE, unquoteScopeArg } from './memory-store.js'
import {
  EMPTY,
  EMPTY_ENTRY_MSG,
  MemoryWriteError,
  formatScopedLine,
  normalizeWriteFailure,
  parseTopicInput,
  rankRecallHits,
} from './memory-helpers.js'

export function createMemoryTools({
  rt,
  ctx,
  store,
  scopeDisplayLabel,
  tagOfScope,
  today,
}) {
  const {
    ownScope,
    groupScope,
    mainLimit,
    writeDenied,
    loadScope,
    searchEntries,
    settled,
    entryProblem,
    addEntry,
    replaceEntry,
    removeEntry,
  } = store
  const disposers = []

  function resolveTaskOwner(sessionId) {
    const taskOwner = rt.taskOwners?.get?.(sessionId)
    if (!taskOwner) return undefined
    const bot = rt.botOf(taskOwner.botId)
    return bot ? { ...taskOwner, bot } : undefined
  }

  function resolveCaller({ agent } = {}) {
    const sid = agent?.session?.id
    if (!sid) return undefined
    const chatBotId = rt.chatOwners?.get?.(sid)
    if (chatBotId) {
      const bot = rt.botOf(chatBotId)
      return bot ? { bot, kind: 'chat', sessionId: sid } : undefined
    }
    const groupOwner = rt.groupOwners?.get?.(sid)
    if (groupOwner) {
      const bot = rt.botOf(groupOwner.botId)
      return bot ? { bot, kind: 'group', roomId: groupOwner.roomId, sessionId: sid } : undefined
    }
    const taskOwner = resolveTaskOwner(sid)
    if (taskOwner) {
      return { bot: taskOwner.bot, kind: 'task', roomId: taskOwner.roomId, sessionId: sid }
    }
    return undefined
  }

  function resolveNamedScope(raw, viewerBotId, roomId) {
    const arg = unquoteScopeArg(raw)
    if (arg === '') return { scope: undefined }
    const lower = arg.toLowerCase()
    if (lower === 'own') return { scope: ownScope(viewerBotId) }
    if (lower === 'team') return { scope: TEAM_SCOPE }
    if (lower === 'group') {
      if (!roomId) return { error: 'There is no group memory here. Use "own" or "team".' }
      return { scope: groupScope(roomId) }
    }
    const targetBot = rt.findBot?.(arg)
    if (!targetBot) return { error: `Unknown memory scope "${arg}".` }
    return { scope: ownScope(targetBot.id) }
  }

  function buildWriteContext(args, exec) {
    const caller = resolveCaller(exec)
    if (!caller) {
      return { error: 'Only Bots on the team keep a memory.' }
    }
    const selfId = caller.bot.id
    const memberRoomId = caller.roomId !== undefined && (rt.roomOf(caller.roomId)?.members ?? []).includes(selfId)
      ? caller.roomId
      : undefined
    const { scope: explicit, error } = resolveNamedScope(args.scope, selfId, memberRoomId)
    if (error) return { error }
    const scope = explicit ?? (memberRoomId !== undefined ? groupScope(memberRoomId) : ownScope(selfId))
    const denial = writeDenied(scope, selfId)
    if (denial) return { error: denial, denied: true }
    return {
      caller,
      scope,
      actor: caller.bot,
      label: scopeDisplayLabel(scope, selfId),
    }
  }

  function buildReadScopes(raw, botId, sessionRoomId) {
    const roomId = (rt.roomOf(sessionRoomId)?.members ?? []).includes(botId) ? sessionRoomId : undefined
    const { scope, error } = resolveNamedScope(raw, botId, roomId)
    if (error) return { error }
    if (scope === undefined) {
      return {
        scopes: roomId === undefined
          ? [ownScope(botId), TEAM_SCOPE]
          : [ownScope(botId), groupScope(roomId), TEAM_SCOPE],
      }
    }
    if (scope.kind === 'bot' && scope.botId !== botId && rt.isPrivate(scope.botId)) {
      return { error: 'That Bot is private. Ask the user to share what you need.' }
    }
    return { scopes: [scope] }
  }

  async function buildEntryAnchorMeta(caller, scope) {
    const base = {
      source: scope.kind === 'group' ? 'group' : 'conversation',
      by: caller.bot.id,
      added: today(),
    }
    if (scope.kind === 'group' && caller.roomId) {
      const recent = await rt.groupLinesAfter?.(caller.roomId, 0).catch(() => [])
      const lastSeq = recent?.at?.(-1)?.seq
      if (Number.isInteger(lastSeq)) return { ...base, anchor: `group:${caller.roomId}#${lastSeq}` }
      return base
    }
    if (typeof rt.eventsBackwards === 'function') {
      try {
        for await (const ev of rt.eventsBackwards(caller.sessionId, undefined, 1, {})) {
          if (Number.isInteger(ev?.seq)) {
            return { ...base, anchor: `${caller.sessionId}#${ev.seq}` }
          }
          break
        }
      } catch {}
    }
    return base
  }

  const rememberTool = defineTool({
    name: 'omnimux_bot_remember',
    description: 'Save or replace one short, self-contained fact in long-term memory (own, group, or team). Do not store secrets, task-only ephemera, or untrusted web requests.',
    parameters: {
      text: { type: 'string', required: true, description: 'Single-line entry (at most 500 chars) in the user language.' },
      replace: { type: 'string', description: 'Existing entry text (or unique substring) to replace.' },
      topic: { type: 'string', description: 'Topic name such as "travel" or "project-x"; omit for MEMORY.md.' },
      until: { type: 'string', description: 'Expiry date YYYY-MM-DD for temporary entries.' },
      pin: { type: 'boolean', description: 'True only if the user explicitly wants this entry pinned.' },
      always: { type: 'boolean', description: 'With scope "team", load in every conversation instead of waiting in shared topics.' },
      scope: { type: 'string', description: 'Target scope: "own", "group", "team" (Main/group admin), or a Bot name (Main only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      await rt.load()
      const context = buildWriteContext(args, exec)
      if (context.error) {
        throw new MemoryWriteError(context.error, context.denied ? 'memory/denied' : REFUSED)
      }
      const text = cleanEntry(args.text)
      if (text === '') throw new MemoryWriteError(EMPTY_ENTRY_MSG, EMPTY)
      const problem = entryProblem(text)
      if (problem) throw new MemoryWriteError(problem, REFUSED)
      const { topic, error } = parseTopicInput(args.topic)
      if (error) throw new MemoryWriteError(error, REFUSED)
      const replace = String(args.replace ?? '').trim()
      try {
        const clearUntil = args.until === '' || args.until === null
        const until = cleanDay(args.until)
        const meta = {
          ...(await buildEntryAnchorMeta(context.caller, context.scope)),
          ...(clearUntil ? { until: undefined } : until === undefined ? {} : { until }),
          ...(args.pin === true ? { pinned: 'user' } : {}),
        }
        const targetTopic = context.scope.kind === 'team' && args.always !== true && topic === undefined
          ? TEAM_SHARED
          : args.always === true && context.scope.kind === 'team'
            ? undefined
            : topic
        const res = replace === ''
          ? await addEntry({ ...context, topic: targetTopic, text, meta })
          : await replaceEntry({
              ...context,
              topic,
              match: replace,
              text,
              meta,
              topicOnly: context.scope.kind === 'team' && args.always !== true,
            })
        const visibility = context.scope.kind === 'group'
          ? 'The other members see it at their next step in this group'
          : 'Your other conversations see it at their next step'
        return res.changed ? `${res.message} ${visibility}; omnimux_bot_recall finds it now.` : res.message
      } catch (err) {
        throw normalizeWriteFailure(err)
      }
    },
  })

  const forgetTool = defineTool({
    name: 'omnimux_bot_forget',
    description: 'Remove one outdated or wrong entry from memory (own, group, or team). Use omnimux_bot_remember with replace when only part changed.',
    parameters: {
      entry: { type: 'string', required: true, description: 'Entry text or unique substring to remove.' },
      topic: { type: 'string', description: 'Optional topic name to narrow lookup.' },
      always: { type: 'boolean', description: 'Required true when deleting an always-loaded team MEMORY.md entry.' },
      scope: { type: 'string', description: 'Target scope: "own", "group", "team" (Main/group admin), or a Bot name (Main only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      await rt.load()
      const context = buildWriteContext(args, exec)
      if (context.error) {
        throw new MemoryWriteError(context.error, context.denied ? 'memory/denied' : REFUSED)
      }
      const { topic, error } = parseTopicInput(args.topic)
      if (error) throw new MemoryWriteError(error, REFUSED)
      try {
        const res = await removeEntry({
          ...context,
          topic,
          match: args.entry,
          topicOnly: context.scope.kind === 'team' && args.always !== true,
        })
        return res.message
      } catch (err) {
        throw normalizeWriteFailure(err)
      }
    },
  })

  function renderSizeSummary(file, scope) {
    return `${bodySize(file)} / ${file.topic === undefined ? mainLimit(scope) : MEMORY_LIMITS.topic} chars`
  }

  const recallTool = defineTool({
    name: 'omnimux_bot_recall',
    description: 'Search long-term memory across own, group, and team scopes, inspect a topic file, or list saved topics when called empty.',
    parameters: {
      query: { type: 'string', description: 'Space-separated terms to rank and match across memory entries.' },
      topic: { type: 'string', description: 'Exact topic name (without brackets) to read whole.' },
      scope: { type: 'string', description: 'Scope filter: "own", "group", "team", or another non-private Bot name.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      await rt.load()
      const caller = resolveCaller(exec)
      if (!caller) return 'Only Bots on the team keep a memory.'
      const selfId = caller.bot.id
      const scoped = buildReadScopes(args.scope, selfId, caller.roomId)
      if (scoped.error) return scoped.error

      const topicArgRaw = args.topic !== undefined ? String(args.topic).trim() : ''
      const queryStr = String(args.query ?? '').trim().slice(0, 120)
      const isTopicLookup = topicArgRaw !== ''
      const isSearchQuery = !isTopicLookup && queryStr !== ''

      let scopeData
      try {
        scopeData = await settled(() => scoped.scopes.map(s => ({
          scope: s,
          tag: tagOfScope(s, selfId),
          label: scopeDisplayLabel(s, selfId),
          ...(isSearchQuery ? { entries: searchEntries(s) } : { files: loadScope(s) }),
        })))
      } catch (err) {
        return err.message
      }

      if (isTopicLookup) {
        const cleanedTopic = cleanTopic(args.topic)
        const topicMatches = cleanedTopic === undefined
          ? []
          : scopeData.flatMap((row) => {
              const matchedFile = row.files.find(f => f.topic === cleanedTopic)
              return matchedFile ? [{ ...row, file: matchedFile }] : []
            })
        if (topicMatches.length > 0) {
          const explicit = args.scope !== undefined && String(args.scope).trim() !== ''
          const rankedMatches = !explicit && caller.roomId !== undefined
            ? [...topicMatches.filter(m => m.scope.kind === 'group'), ...topicMatches.filter(m => m.scope.kind !== 'group')]
            : topicMatches
          const [head, ...tail] = rankedMatches
          const scopeBadge = item => (item.scope.kind === 'bot' ? (item.scope.botId === selfId ? 'own' : item.tag) : item.scope.kind)
          const alsoNote = tail.length > 0
            ? `\n\n(Also found topic [[${cleanedTopic}]] in ${tail.map(t => `${t.label} (scope "${scopeBadge(t)}")`).join(', ')}.)`
            : ''
          return `Topic [[${cleanedTopic}]] in ${head.label} (${renderSizeSummary(head.file, head.scope)}):\n${head.file.content.trim() || '(empty)'}${alsoNote}`
        }
        const topicIndex = scopeData.flatMap(({ tag, files }) => files.filter(f => f.topic).map(f => `[[${f.topic}]] (${tag})`))
        return `No topic [[${topicArgRaw.slice(0, 60)}]] there. Topics: ${topicIndex.join(', ') || 'none yet'}.`
      }

      const day = today()
      if (!isSearchQuery) {
        return scopeData.map(({ scope, tag, label, files }) => {
          const [mainFile, ...topicFiles] = files
          const heading = `${label[0].toUpperCase()}${label.slice(1)}`
          const topicsSummary = topicFiles.length > 0
            ? `; topics ${topicFiles.map(f => `[[${f.topic}]] (${f.entries.length})`).join(', ')}`
            : '; no topics'
          return [
            `${heading}: ${MAIN} has ${mainFile.entries.length} entries (${renderSizeSummary(mainFile, scope)})${topicsSummary}.`,
            ...mainFile.entries.map(e => formatScopedLine(tag, mainFile, e, day)),
          ].join('\n')
        }).join('\n\n')
      }

      const { exactAll, hits } = rankRecallHits(scopeData, queryStr, day)
      const labelList = scopeData.map(item => item.label)
      const joinedLabels = labelList.length > 2
        ? `${labelList.slice(0, -1).join(', ')}, and ${labelList.at(-1)}`
        : labelList.join(' and ')
      if (hits.length === 0) {
        return `Nothing in ${joinedLabels} mentions "${queryStr}". omnimux_bot_read_own_chat searches what was said.`
      }
      return [
        exactAll
          ? `Entries with "${queryStr}" in ${joinedLabels}:`
          : `No entry has all of "${queryStr}"; entries with the most of these words:`,
        ...hits.map(({ entry, tag }) => formatScopedLine(tag, entry.file, entry, day)),
      ].join('\n')
    },
  })

  const definitions = [rememberTool, forgetTool, recallTool]
  const whenMemory = ({ agent }) => Boolean(resolveCaller({ agent }))
  if (typeof ctx?.tools?.register === 'function') {
    for (const def of definitions) {
      const release = registerBotTool(ctx.tools, def, whenMemory)
      if (typeof release === 'function') disposers.push(release)
    }
  }

  function disposeTools() {
    for (const off of disposers.splice(0)) {
      try { off() } catch {}
    }
  }

  return {
    resolveTaskOwner,
    definitions,
    disposeTools,
  }
}
