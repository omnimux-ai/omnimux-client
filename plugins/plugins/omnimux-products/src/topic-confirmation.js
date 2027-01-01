import { ProductsError } from './errors.js'

const TOPICS_TOOL = 'products_topics'
const LOOKBACK_EVENTS = 2048
const EXTERNAL_REQUEST = /^(?:api|im|via|kickoff):/i
const CHINESE_NUMBERS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

function confirmationRequired() {
  return new ProductsError(
    'topic-confirmation-required',
    '请明确指定要采纳或撤销的选题。可在本对话刚展示的列表中指定编号或题名，也可在产品库操作。',
  )
}

function normalizedText(text) {
  return text.normalize('NFKC').trim()
}

function plainText(content) {
  return Array.isArray(content)
    && content.length > 0
    && content.every(block => block?.type === 'text' && typeof block.text === 'string')
    ? content.map(block => block.text).join('\n')
    : ''
}

function isOwnerPrompt(message) {
  const source = message?.source
  return message?.role === 'user'
    && source?.kind === 'user'
    && source.principal === undefined
    && source.handoff !== true
    && typeof source.rpcId === 'string'
    && source.rpcId.trim() !== ''
    && !EXTERNAL_REQUEST.test(source.rpcId)
    && typeof message.id === 'string'
    && message.id.length > 0
}

function parseDecision(message) {
  const text = normalizedText(plainText(message.content)).replace(/[。!.\s]+$/u, '')
  const chinese = /^(就用|那就用|我选|我们选|确定用|确认使用|确认采用|确认采纳|选择|选定|采用|采纳|选|用|撤销采纳|取消采纳|撤销采用|取消采用)\s*(?:第\s*([1-9]\d?|[一二两三四五六七八九十])\s*(?:条|个|项)|《([^《》\r\n]+)》)\s*(?:吧)?$/u.exec(text)
  if (chinese) {
    const [, verb, number, title] = chinese
    const adopted = !/^(?:撤销|取消)/u.test(verb)
    if (title) return { adopted, title: normalizedText(title) }
    const position = number === '两' ? 2 : CHINESE_NUMBERS.indexOf(number) + 1 || Number(number)
    return { adopted, position }
  }
  const english = /^(?:(use|pick|choose|adopt|go with)|(undo adoption of|withdraw adoption of))\s+(?:topic|option)\s+([1-9]\d?)$/i.exec(text)
  if (english) return { adopted: english[1] !== undefined, position: Number(english[3]) }
  return null
}

function jsonObject(text) {
  if (typeof text !== 'string') return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function isGenerateCall(event) {
  return event.type === 'tool/call' && event.data?.name === TOPICS_TOOL
    && jsonObject(event.data.arguments)?.action === 'generate'
}

function displayedNumberedTitles(message) {
  const textBlocks = message?.content?.filter(block => block?.type === 'text') ?? []
  const text = textBlocks.map(block => block.text).join('\n')
  let fence = ''
  const rows = []
  for (const line of text.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = ''
      continue
    }
    if (fence) continue
    const row = /^ {0,3}(?:#{1,6}[ \t]+)?(?:\*\*)?([1-9]\d?)[.)、．][ \t]*(.+)$/u.exec(line)
    if (!row) continue
    const title = normalizedText(row[2]).replace(/^(?:\*\*|__)/u, '').replace(/(?:\*\*|__)$/u, '').trim()
    rows.push({ position: Number(row[1]), title })
  }
  return rows
}

export function presentedInOrder(message, topics) {
  const shown = displayedNumberedTitles(message)
  return shown.length === topics.length && shown.every((row, index) =>
    row.position === index + 1 && row.title === normalizedText(topics[index].title))
}

function presentedBatch(sameTurn) {
  const calls = sameTurn.filter(isGenerateCall)
  const end = sameTurn.find(event => event.type === 'turn/end')
  if (end?.data?.reason?.kind !== 'completed' || !calls.length) return null
  const result = sameTurn.findLast(event => event.type === 'tool/result' && calls.some(call =>
    event.seq > call.seq && event.data?.message?.toolCallId === call.data.callId))
  const message = result?.data?.message
  const batch = message?.role === 'tool' && message.source?.kind === 'tool' && !message.isError
    ? jsonObject(plainText(message.content))
    : null
  if (batch?.ok !== true || typeof batch.batchId !== 'string' || !Array.isArray(batch.topics)
    || !batch.topics.length || batch.topics.some(topic => typeof topic?.title !== 'string')) return null
  const answer = sameTurn.findLast(event => event.type === 'assistant/message'
    && event.seq > result.seq && event.seq < end.seq && !event.data.interrupted)
  return presentedInOrder(answer?.data?.message, batch.topics) ? { batch, end } : null
}

function resolvePresentedBatch(events, productId, topics, decision) {
  const groups = new Map()
  for (const event of events) {
    if (event.data?.turn == null) continue
    if (!groups.has(event.data.turn)) groups.set(event.data.turn, [])
    groups.get(event.data.turn).push(event)
  }

  const matches = [...groups.values()].map(presentedBatch).filter(entry => entry && entry.batch.topics.some(topic =>
    decision.position ? topic.position === decision.position : normalizedText(topic.title) === decision.title))
  if (matches.length !== 1) throw confirmationRequired()
  const { batch, end } = matches[0]
  if (batch.productId !== productId) throw confirmationRequired()
  if (decision.position && events.some(event => event.seq > end.seq && (isGenerateCall(event)
    || (event.type === 'assistant/message' && displayedNumberedTitles(event.data?.message).length > 1)))) {
    throw confirmationRequired()
  }

  const savedTopics = topics.filter(topic => topic.batchId === batch.batchId)
    .sort((a, b) => a.position - b.position)
  if (savedTopics.length !== batch.topics.length || savedTopics.some((topic, i) => {
    const receipt = batch.topics[i]
    return topic.position !== i + 1 || !receipt || receipt.id !== topic.id
      || receipt.position !== topic.position || receipt.title !== topic.title
  })) throw confirmationRequired()

  return savedTopics
}

/**
 * Bind a proposed write to an explicit owner choice in the current root conversation.
 * Tool arguments never establish who confirmed or which displayed title a number denotes.
 */
export async function confirmTopicAdoption({ ctx, exec, productId, topics, topicId, adopted, expectedRevision }) {
  const session = exec?.agent?.session
  const agents = ctx?.get?.('agents')
  if (!session || exec.parent || session.header?.origin === 'subagent' || session.header?.origin === 'side'
    || typeof session.readEvents !== 'function' || typeof agents?.turnBoundaryOf !== 'function') {
    throw confirmationRequired()
  }

  const boundary = agents.turnBoundaryOf(session)
  const turnStart = boundary.openTurnStartSeq
  if (!Number.isSafeInteger(turnStart) || !Number.isSafeInteger(session.seq)) throw confirmationRequired()
  const inheritedEventCount = session.inheritedEventCount
  if (!Number.isSafeInteger(inheritedEventCount) || turnStart < inheritedEventCount) throw confirmationRequired()
  const eventStart = Math.max(inheritedEventCount, turnStart - LOOKBACK_EVENTS)
  const events = await session.readEvents(eventStart, session.seq)
  exec.signal?.throwIfAborted()
  if (agents.turnBoundaryOf(session).openTurnStartSeq !== turnStart) throw confirmationRequired()
  const invocation = events.find(event => event.seq >= turnStart && event.type === 'tool/call'
    && event.data?.name === TOPICS_TOOL && event.data.callId === exec.callId
    && event.data.turn === boundary.lastTurn)
  if (!invocation) throw confirmationRequired()

  const userPrompts = events.filter(event => event.seq > turnStart && event.seq < invocation.seq
    && event.type === 'user/message' && event.data?.source?.kind === 'user')
  const prompt = userPrompts.length === 1 ? userPrompts[0] : null
  if (!prompt || !isOwnerPrompt(prompt.data)) throw confirmationRequired()
  const decision = parseDecision(prompt.data)
  if (!decision || adopted !== decision.adopted) throw confirmationRequired()

  const batch = resolvePresentedBatch(events.filter(event => event.seq < turnStart), productId, topics, decision)
  const chosen = batch.filter(topic => decision.position !== undefined
    ? topic.position === decision.position
    : normalizedText(topic.title) === decision.title)
  if (chosen.length !== 1 || chosen[0].id !== topicId) throw confirmationRequired()

  const topic = chosen[0]
  if (topic.adopted !== adopted && Number.isFinite(topic.decisionAt) && topic.decisionAt > prompt.time) {
    throw new ProductsError('topic-decision-conflict', '选题状态已变化，请核对当前状态后再确认。')
  }
  const revision = expectedRevision === undefined ? topic.revision : expectedRevision
  if (!Number.isSafeInteger(revision) || revision < 0) throw confirmationRequired()
  return { topicId: topic.id, adopted, expectedRevision: revision, requestId: prompt.data.id }
}
