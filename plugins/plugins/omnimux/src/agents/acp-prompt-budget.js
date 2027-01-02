import { createHash } from 'node:crypto'
import { CONTEXT_WINDOW_EXCEEDED_CODE, LlmError } from '@deepseek-ai/dsh-llm'

export const HANDOFF_MAX_CHARS = 36_000
export const TOOL_SUMMARY_MAX_CHARS = 1_500
const SYSTEM_META_MAX_BYTES = 64 * 1024
const SKILL_CATALOG_RE = /<system-reminder>[\s\S]*?<available_skills>[\s\S]*?<\/available_skills>[\s\S]*?<\/system-reminder>/
const SKILL_LINE_RE = /^\s*-\s+(`[^`]+`|[A-Za-z0-9._-]+)(?:\s*:|$)/

function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)
}

export function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

export function utf8Bytes(text) {
  return Buffer.byteLength(String(text ?? ''), 'utf8')
}

function sliceUtf8(text, maxBytes, suffix = '') {
  const input = String(text ?? '')
  if (maxBytes <= 0) return ''
  if (utf8Bytes(input) <= maxBytes) return input
  const suffixBytes = utf8Bytes(suffix)
  const budget = Math.max(0, maxBytes - suffixBytes)
  if (budget === 0) return suffix.slice(0, maxBytes)
  const buf = Buffer.from(input, 'utf8')
  let end = Math.min(budget, buf.length)
  // Step back over UTF-8 continuation bytes (10xxxxxx) so multi-byte characters stay intact.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1
  return buf.subarray(0, end).toString('utf8') + suffix
}

function truncateChars(text, maxChars, suffix = '…') {
  const input = String(text ?? '')
  if (input.length <= maxChars) return input
  return input.slice(0, Math.max(0, maxChars - suffix.length)) + suffix
}

export function validateControlOptions(options, name) {
  if (options.reasoningEffort !== undefined && !validId(options.reasoningEffort)) {
    throw new LlmError(name + ' does not support reasoning effort', 'UNSUPPORTED_REASONING_EFFORT')
  }
  const allowMaxTokens = options.purpose === 'compaction'
  if (options.temperature !== undefined
    || (!allowMaxTokens && options.maxTokens !== undefined)
    || options.stop?.length
    || (options.toolChoice !== undefined && !['auto', 'none'].includes(options.toolChoice))) {
    throw new LlmError(name + ' supports plain text conversation controls only', 'UNSUPPORTED_OPTION')
  }
}

function classifyMessage(message, text) {
  const source = message?.source && typeof message.source === 'object' ? message.source : undefined
  if (source?.kind === 'skill-catalog') {
    return { category: 'skill-catalog', snapshotKind: 'skill-catalog' }
  }
  if (source?.form === 'catalog') {
    const kind = typeof source.kind === 'string' && source.kind ? source.kind : 'default'
    return {
      category: 'skill-catalog',
      snapshotKind: kind === 'skill-catalog' ? 'skill-catalog' : `catalog:${kind}`,
    }
  }
  if (message.role === 'user' && SKILL_CATALOG_RE.test(text)) {
    return { category: 'skill-catalog', snapshotKind: 'skill-catalog' }
  }
  if (source?.form === 'snapshot') {
    const kind = typeof source.kind === 'string' && source.kind ? source.kind : 'runtime-context'
    return { category: 'snapshot', snapshotKind: `snapshot:${kind}` }
  }
  return { category: message.role, snapshotKind: null }
}

function extractMessageText(message, name) {
  const role = message?.role
  const blocks = Array.isArray(message?.content) ? message.content : []
  const parts = []

  if (role === 'tool') {
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text) {
        parts.push(block.text)
      } else if (block?.type && block.type !== 'reasoning') {
        parts.push('[non-text tool content omitted]')
      }
    }
    const joined = truncateChars(parts.join('\n'), TOOL_SUMMARY_MAX_CHARS, '\n[... tool output truncated ...]')
    return joined ? `[Tool result]: ${joined}` : ''
  }

  if (role === 'assistant') {
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      } else if (block?.type === 'tool-call') {
        const toolName = typeof block.name === 'string' && block.name.trim() ? block.name.trim() : 'tool'
        parts.push(`[Tool call: ${toolName}]`)
      } else if (block?.type && block.type !== 'reasoning' && block.type !== 'tool-addition' && block.type !== 'tool-removal') {
        throw new LlmError(name + ' supports text messages only', 'UNSUPPORTED_CONTENT')
      }
    }
    return parts.join('\n')
  }

  if (role === 'developer') {
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      else if (block?.type && block.type !== 'reasoning' && block.type !== 'tool-addition' && block.type !== 'tool-removal') {
        throw new LlmError(name + ' supports text messages only', 'UNSUPPORTED_CONTENT')
      }
    }
    return parts.join('\n')
  }

  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (block?.type !== 'reasoning' && block?.type !== 'tool-addition' && block?.type !== 'tool-removal') {
      throw new LlmError(name + ' supports text messages only', 'UNSUPPORTED_CONTENT')
    }
  }
  return parts.join('\n')
}

export function normalizeConversation(options, name) {
  const systemParts = []
  if (typeof options.system === 'string' && options.system) {
    systemParts.push(options.system)
  }
  const records = []
  const messages = Array.isArray(options.messages) ? options.messages : []
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    if (message.role === 'system') {
      const text = extractMessageText(message, name)
      if (text) systemParts.push(text)
      continue
    }
    const text = extractMessageText(message, name)
    if (!text) continue
    const { category, snapshotKind } = classifyMessage(message, text)
    const contentHash = sha256Hex(text)
    const key = `${message.role}:${contentHash}`
    records.push({
      role: message.role,
      text,
      category,
      snapshotKind,
      contentHash,
      key,
    })
  }
  if (!records.some(({ role }) => role === 'user')) {
    throw new LlmError(name + ' requires a user message', 'INVALID_REQUEST')
  }
  const systemText = systemParts.join('\n\n')
  return {
    systemText,
    systemPromptHash: sha256Hex(systemText),
    records,
  }
}

export function deduplicateSnapshots(records) {
  const lastIndexByKind = new Map()
  for (let i = 0; i < records.length; i += 1) {
    const kind = records[i]?.snapshotKind
    if (kind) lastIndexByKind.set(kind, i)
  }
  return records.filter((record, index) => !record?.snapshotKind || lastIndexByKind.get(record.snapshotKind) === index)
}

export function extractLatestSnapshotsMap(records) {
  const map = {}
  for (const record of records) {
    if (record?.snapshotKind) map[record.snapshotKind] = record.contentHash
  }
  return map
}

export function planAcpTurn({ state, options, spec }) {
  const name = spec?.name || 'ACP CLI'
  validateControlOptions(options, name)
  const { systemText, systemPromptHash, records } = normalizeConversation(options, name)
  const allKeys = records.map((record) => record.key)
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : ''

  if (options.purpose !== undefined || !sessionId || spec?.sessionMode !== 'stateful-delta') {
    return {
      mode: 'ephemeral',
      reason: options.purpose !== undefined ? `purpose:${options.purpose}` : (!sessionId ? 'no-session' : 'stateless'),
      systemText,
      systemPromptHash,
      records,
      deltaRecords: records,
      allKeys,
    }
  }

  const deliveredKeys = Array.isArray(state?.deliveredKeys) ? state.deliveredKeys : []
  const hasSession = Boolean(state?.cliSessionId && deliveredKeys.length > 0)
  const prefixMatches = hasSession
    && deliveredKeys.length <= allKeys.length
    && deliveredKeys.every((key, index) => allKeys[index] === key)
  const tail = prefixMatches ? records.slice(deliveredKeys.length) : records
  const hasExternalAssistantOrTool = prefixMatches && tail.some((record) => record.role === 'assistant' || record.role === 'tool')
  const systemUnchanged = hasSession && state.systemPromptHash === systemPromptHash

  if (hasSession && prefixMatches && !hasExternalAssistantOrTool && systemUnchanged && tail.length > 0) {
    const previousSnapshots = state?.lastSentSnapshots && typeof state.lastSentSnapshots === 'object'
      ? state.lastSentSnapshots
      : {}
    const dedupedTail = deduplicateSnapshots(tail)
    const filteredTail = dedupedTail.filter((record) => (
      !record.snapshotKind || previousSnapshots[record.snapshotKind] !== record.contentHash
    ))
    const deltaRecords = filteredTail.length > 0 ? filteredTail : [dedupedTail[dedupedTail.length - 1]]
    return {
      mode: 'delta',
      reason: 'continue',
      systemText,
      systemPromptHash,
      records,
      deltaRecords,
      allKeys,
    }
  }

  const reason = !hasSession
    ? 'initial'
    : !prefixMatches
      ? 'history-diverged'
      : hasExternalAssistantOrTool
        ? 'external-turn'
        : !systemUnchanged
          ? 'system-changed'
          : 'empty-tail'
  return {
    mode: 'handoff',
    reason,
    systemText,
    systemPromptHash,
    records,
    deltaRecords: records,
    allKeys,
  }
}

function compactSkillCatalog(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const names = []
  for (const line of lines) {
    const match = SKILL_LINE_RE.exec(line)
    if (match) names.push(match[1])
  }
  if (names.length === 0) {
    return sliceUtf8(text, 4096, '\n[... skill catalog trimmed to fit ACP prompt budget ...]')
  }
  const hasReminder = text.includes('<system-reminder>')
  const body = [
    `Available skills (${names.length}; descriptions omitted to fit ACP prompt budget):`,
    ...names.map((name) => `- ${name}`),
  ].join('\n')
  return hasReminder ? `<system-reminder>\n${body}\n</system-reminder>` : body
}

function pickTrailingUserIndex(records) {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i].role === 'user' && records[i].category === 'user') return i
  }
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i].role === 'user') return i
  }
  return -1
}

function capPriorTurnsByChars(priorTurns, maxChars) {
  if (priorTurns.length === 0) return { kept: [], omittedCount: 0 }
  let total = 0
  const kept = []
  for (let i = priorTurns.length - 1; i >= 0; i -= 1) {
    const turn = priorTurns[i]
    const cost = turn.text.length + 16
    if (kept.length > 0 && total + cost > maxChars) break
    if (kept.length === 0 && cost > maxChars) {
      kept.push({
        ...turn,
        text: truncateChars(turn.text, Math.max(128, maxChars - 32), '\n[... turn trimmed ...]'),
      })
      total = maxChars
      break
    }
    kept.push(turn)
    total += cost
  }
  kept.reverse()
  return { kept, omittedCount: priorTurns.length - kept.length }
}

function formatRoleEntry(record) {
  const label = record.role === 'assistant'
    ? 'Assistant'
    : record.role === 'tool'
      ? 'Tool'
      : record.role === 'developer'
        ? 'Developer'
        : 'User'
  return `[${label}]\n${record.text}`
}

function renderStructuredPrompt({ inlineSystemText, contextItems, priorTurns, omittedPriorCount, trailingUser, isHandoff }) {
  const sections = []
  if (inlineSystemText) {
    sections.push(`System instructions:\n${inlineSystemText}`)
  }
  if (contextItems.length > 0) {
    sections.push(`Active context:\n${contextItems.map((item) => item.text).join('\n\n')}`)
  }
  if (omittedPriorCount > 0 || priorTurns.length > 0) {
    const heading = isHandoff
      ? 'Conversation handoff (preceding turns; answer only the final user message in text without using tools):'
      : 'Preceding conversation (answer only the final user message in text without using tools):'
    const lines = []
    if (omittedPriorCount > 0) {
      lines.push(`[${omittedPriorCount} earlier conversation messages omitted for context budget]`)
    }
    for (const turn of priorTurns) lines.push(formatRoleEntry(turn))
    sections.push(`${heading}\n${lines.join('\n\n')}`)
  } else if (inlineSystemText || contextItems.length > 0) {
    sections.push('Answer the final user message in text without using tools.')
  }
  if (trailingUser) {
    sections.push(`User message:\n${trailingUser.text}`)
  }
  return sections.join('\n\n')
}

function renderDeltaPrompt(items) {
  if (items.length === 1 && items[0].role === 'user' && items[0].category === 'user') {
    return items[0].text
  }
  const trailingIndex = pickTrailingUserIndex(items)
  if (trailingIndex === -1) {
    return items.map((item) => item.text).join('\n\n')
  }
  const sections = []
  for (let i = 0; i < items.length; i += 1) {
    if (i === trailingIndex) continue
    sections.push(items[i].text)
  }
  sections.push(items[trailingIndex].text)
  return sections.join('\n\n')
}

function renderLegacyJsonPrompt(systemText, dedupedRecords) {
  const history = []
  if (systemText) history.push({ role: 'system', text: systemText })
  for (const record of dedupedRecords) {
    history.push({ role: record.role, text: record.text })
  }
  return 'Answer the final user message in text without using tools. The JSON contains the preceding conversation and its message roles.\n'
    + JSON.stringify(history)
}

function exceedsBudgetError(name, detail) {
  return new LlmError(`${name} ${detail}`, CONTEXT_WINDOW_EXCEEDED_CODE)
}

export function buildPromptForPlan({ plan, spec, purpose, legacyEphemeralFormat = false }) {
  const name = spec?.name || 'ACP CLI'
  const maxPromptBytes = Number.isInteger(spec?.maxPromptBytes) && spec.maxPromptBytes > 0
    ? spec.maxPromptBytes
    : Number.POSITIVE_INFINITY
  const effectivePurpose = purpose ?? (plan.mode === 'ephemeral' && plan.reason?.startsWith('purpose:') ? plan.reason.slice('purpose:'.length) : undefined)

  if (plan.mode === 'ephemeral') {
    const deduped = deduplicateSnapshots(plan.records)
    if (effectivePurpose === 'compaction') {
      const promptText = renderLegacyJsonPrompt(plan.systemText, deduped)
      const promptBytes = utf8Bytes(promptText)
      if (promptBytes > maxPromptBytes) {
        throw exceedsBudgetError(name, `compaction prompt exceeds ${maxPromptBytes} bytes (${promptBytes} bytes)`)
      }
      return { promptText, promptBytes, sessionNewMeta: undefined, trailingUserPresent: true }
    }
    if (legacyEphemeralFormat) {
      const legacyText = renderLegacyJsonPrompt(plan.systemText, deduped)
      const legacyBytes = utf8Bytes(legacyText)
      if (legacyBytes <= maxPromptBytes) {
        return { promptText: legacyText, promptBytes: legacyBytes, sessionNewMeta: undefined, trailingUserPresent: true }
      }
    }
    return buildBudgetedStructured({
      name,
      dedupedRecords: deduped,
      inlineSystemText: plan.systemText,
      sessionNewMeta: undefined,
      maxPromptBytes,
      isHandoff: false,
    })
  }

  if (plan.mode === 'delta') {
    const items = plan.deltaRecords.map((item) => ({ ...item }))
    const trailingIndex = pickTrailingUserIndex(items)
    let promptText = renderDeltaPrompt(items)
    let promptBytes = utf8Bytes(promptText)
    if (promptBytes <= maxPromptBytes) {
      return { promptText, promptBytes, sessionNewMeta: undefined, trailingUserPresent: true }
    }
    // Step 1: compact oversized skill catalogs.
    for (let i = 0; i < items.length && promptBytes > maxPromptBytes; i += 1) {
      if (i === trailingIndex) continue
      if (items[i].category === 'skill-catalog') {
        items[i] = { ...items[i], text: compactSkillCatalog(items[i].text) }
        promptText = renderDeltaPrompt(items)
        promptBytes = utf8Bytes(promptText)
      }
    }
    // Step 2: trim non-final auxiliary context blocks.
    for (let i = 0; i < items.length && promptBytes > maxPromptBytes; i += 1) {
      if (i === trailingIndex) continue
      const excess = promptBytes - maxPromptBytes
      const nextBudget = Math.max(256, utf8Bytes(items[i].text) - excess - 64)
      items[i] = {
        ...items[i],
        text: sliceUtf8(items[i].text, nextBudget, '\n[... context trimmed to fit ACP prompt budget ...]'),
      }
      promptText = renderDeltaPrompt(items)
      promptBytes = utf8Bytes(promptText)
    }
    // Step 3: drop non-final auxiliary items oldest-first if still over budget.
    if (promptBytes > maxPromptBytes && trailingIndex >= 0) {
      const trailingItem = items[trailingIndex]
      const kept = items.filter((_, i) => i !== trailingIndex)
      while (kept.length > 0 && promptBytes > maxPromptBytes) {
        kept.shift()
        promptText = renderDeltaPrompt([...kept, trailingItem])
        promptBytes = utf8Bytes(promptText)
      }
    }
    if (promptBytes > maxPromptBytes) {
      throw exceedsBudgetError(name, `prompt exceeds single-message budget (${maxPromptBytes} bytes)`)
    }
    return { promptText, promptBytes, sessionNewMeta: undefined, trailingUserPresent: true }
  }

  // Handoff / initial turn.
  const deduped = deduplicateSnapshots(plan.records)
  const useAntigravityMeta = spec?.systemPromptMeta === 'antigravity' && Boolean(plan.systemText)
  const sessionNewMeta = useAntigravityMeta
    ? {
        antigravity: {
          systemPrompt: {
            append: sliceUtf8(
              plan.systemText,
              SYSTEM_META_MAX_BYTES,
              '\n[... system prompt truncated to meta limit ...]',
            ),
          },
        },
      }
    : undefined
  return buildBudgetedStructured({
    name,
    dedupedRecords: deduped,
    inlineSystemText: useAntigravityMeta ? '' : plan.systemText,
    sessionNewMeta,
    maxPromptBytes,
    isHandoff: plan.reason !== 'initial',
  })
}

function buildBudgetedStructured({ name, dedupedRecords, inlineSystemText, sessionNewMeta, maxPromptBytes, isHandoff }) {
  const trailingIndex = pickTrailingUserIndex(dedupedRecords)
  const trailingUser = trailingIndex >= 0 ? dedupedRecords[trailingIndex] : null
  const contextItems = []
  const rawPriorTurns = []
  for (let i = 0; i < dedupedRecords.length; i += 1) {
    if (i === trailingIndex) continue
    const record = dedupedRecords[i]
    if (record.category === 'skill-catalog' || record.category === 'snapshot') {
      contextItems.push({ ...record })
    } else {
      rawPriorTurns.push({ ...record })
    }
  }

  const capped = capPriorTurnsByChars(rawPriorTurns, HANDOFF_MAX_CHARS)
  const priorTurns = capped.kept
  let omittedPriorCount = capped.omittedCount
  let activeSystem = inlineSystemText || ''
  let activeContext = contextItems

  const render = () => renderStructuredPrompt({
    inlineSystemText: activeSystem,
    contextItems: activeContext,
    priorTurns,
    omittedPriorCount,
    trailingUser,
    isHandoff,
  })

  let promptText = render()
  let promptBytes = utf8Bytes(promptText)

  // Step 1: drop oldest prior turns one by one while keeping the trailing user message intact.
  while (promptBytes > maxPromptBytes && priorTurns.length > 0) {
    priorTurns.shift()
    omittedPriorCount += 1
    promptText = render()
    promptBytes = utf8Bytes(promptText)
  }

  // Step 2: compact oversized skill-catalog entries to name indexes.
  for (let i = 0; i < activeContext.length && promptBytes > maxPromptBytes; i += 1) {
    if (activeContext[i].category === 'skill-catalog') {
      activeContext[i] = { ...activeContext[i], text: compactSkillCatalog(activeContext[i].text) }
      promptText = render()
      promptBytes = utf8Bytes(promptText)
    }
  }

  // Step 3: trim remaining auxiliary snapshot / reminder blocks proportionally.
  for (let i = 0; i < activeContext.length && promptBytes > maxPromptBytes; i += 1) {
    const currentBytes = utf8Bytes(activeContext[i].text)
    if (currentBytes <= 256) continue
    const excess = promptBytes - maxPromptBytes
    const targetBytes = Math.max(256, currentBytes - excess - 128)
    activeContext[i] = {
      ...activeContext[i],
      text: sliceUtf8(activeContext[i].text, targetBytes, '\n[... context trimmed to fit ACP prompt budget ...]'),
    }
    promptText = render()
    promptBytes = utf8Bytes(promptText)
  }

  // Step 4: trim inline system instructions (head-preserving) if still over budget.
  if (promptBytes > maxPromptBytes && activeSystem) {
    const systemBytes = utf8Bytes(activeSystem)
    const excess = promptBytes - maxPromptBytes
    const targetBytes = Math.max(256, systemBytes - excess - 128)
    activeSystem = targetBytes < systemBytes
      ? sliceUtf8(activeSystem, targetBytes, '\n[... system instructions trimmed to fit ACP prompt budget ...]')
      : activeSystem
    promptText = render()
    promptBytes = utf8Bytes(promptText)
  }

  // Step 5: drop remaining auxiliary context blocks oldest-first if still over budget.
  while (promptBytes > maxPromptBytes && activeContext.length > 0) {
    activeContext = activeContext.slice(1)
    promptText = render()
    promptBytes = utf8Bytes(promptText)
  }

  // Step 6: drop inline system text completely as last resort before refusing.
  if (promptBytes > maxPromptBytes && activeSystem) {
    activeSystem = ''
    promptText = render()
    promptBytes = utf8Bytes(promptText)
  }

  if (promptBytes > maxPromptBytes) {
    throw exceedsBudgetError(name, `prompt exceeds single-message budget (${maxPromptBytes} bytes)`)
  }
  return { promptText, promptBytes, sessionNewMeta, trailingUserPresent: true }
}
