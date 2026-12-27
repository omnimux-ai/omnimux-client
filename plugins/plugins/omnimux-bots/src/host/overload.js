/**
 * Pure error-classification and token-limit parsing helpers for context-window
 * overflows, combined input+output 400 rejections, and rate/quota exclusions.
 */

export const MIN_LEARNED_WINDOW = 1_024

// Rate, quota, and time-period limits are never per-request context-window
// overflows and must never be exempted by combined input+output token phrasing.
export const RATE_OR_QUOTA_LIMIT = new RegExp(
  [
    String.raw`\b(?:rate[\s_-]*limit|tpm|rpm|tpd|rpd|quota|usage\s+limit)\b`,
    String.raw`\b(?:hourly|daily|weekly|monthly|yearly|annual)\b`,
    String.raw`\bper\s+(?:\d+\s+)?(?:sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|years?)\b`,
    String.raw`\/\s*(?:sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|years?)\b`,
    String.raw`\btokens?\s*\/\s*(?:s|m|h)\b`,
  ].join('|'),
  'i',
)

const COMBINED_IO_PAIR = String.raw`(?:input\s+(?:and|\+|&)\s+output|output\s+(?:and|\+|&)\s+input|prompt\s+(?:and|\+|&)\s+completion|completion\s+(?:and|\+|&)\s+prompt)`
const COMBINED_IO_TOKENS_SOURCE = String.raw`\b(?:combined|total)\s+${COMBINED_IO_PAIR}\s+tokens?\b`
export const COMBINED_IO_TOKENS_TERM = new RegExp(COMBINED_IO_TOKENS_SOURCE, 'i')
const COMBINED_IO_TOKENS_TERMS = new RegExp(COMBINED_IO_TOKENS_SOURCE, 'gi')

const INPUT_SUBJECT_TOKEN = String.raw`\b(?:input(?:\s+(?:length|tokens?))?|prompt(?:\s+(?:length|tokens?))?|messages?)\b`
const OUTPUT_SUBJECT_TOKEN = String.raw`[\x60'"]?\b(?:max[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens)\b[\x60'"]?`
const COMBINED_CONNECTOR = String.raw`(?:,?\s*(?:and|plus|\+|combined\s+with|together\s+with)\s*)`
const EXCEED_CONTEXT_TAIL = String.raw`(?:,?\s*)(?:exceed(?:s|ed)?|overflow(?:s|ed)?|surpass(?:es|ed)?)\s+(?:the\s+)?(?:model(?:'s)?\s+)?(?:maximum\s+)?(?:context(?:\s+(?:length|window|limit))?|(?:combined|total)\s+${COMBINED_IO_PAIR}\s+tokens?\s*(?:limit|cap|maximum|max)?)`
const COMBINED_SUBJECT_EXCEED = new RegExp(
  `(?:${INPUT_SUBJECT_TOKEN}${COMBINED_CONNECTOR}${OUTPUT_SUBJECT_TOKEN}|${OUTPUT_SUBJECT_TOKEN}${COMBINED_CONNECTOR}${INPUT_SUBJECT_TOKEN})[^.\\n;]{0,30}${EXCEED_CONTEXT_TAIL}`,
  'i',
)

const OUTPUT_CONFIG_LIMIT = /\b(?:max[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens)\b[^.\n;]{0,60}(?:\b(?:too\s+(?:large|high|big)|exceed(?:s|ed)?|must\s+be\s+(?:at\s+most|less|<=)|invalid|out\s+of\s+range|greater\s+than|limit)|>\s*\d)|\b(?:invalid|unsupported)\s+(?:value\s+for\s+)?[`'"]?(?:max_tokens|max_output_tokens|max_completion_tokens)[`'"]?|\b(?:output|completion)\s+tokens?\s+(?:limit|exceed(?:s|ed)?|too\s+large)\b/i
const STRICT_OUTPUT_PARAM_INVALID = /\b(?:max[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens)\b[^.\n;]{0,60}\b(?:must\s+be\s+(?:(?:at\s+most|less)\b|<=)|(?:invalid|out\s+of\s+range)\b)|\b(?:invalid|unsupported)\s+(?:value\s+for\s+)?[`'"]?(?:max_tokens|max_output_tokens|max_completion_tokens)[`'"]?/i

const BYTE_PAYLOAD_LIMIT = /(?:^|\b)(?:413(?:\s|:|$|\))|http\s*413\b|status(?:\s+code)?\s*413\b)|(?<![a-z0-9_])request_too_large(?![a-z0-9_])|\b(?:payload|request\s+entity|entity|request\s+body|content|upload)\s+(?:is\s+)?too\s+large\b|\bfailed\s+to\s+buffer\s+the\s+request\s+body\b|\blength\s+limit\s+exceeded\b|\b(?:body|payload|request|content)\s+size\b[^.\n;]{0,40}\b(?:exceed(?:s|ed)?|limit|too\s+large)\b/i
const BYTE_PAYLOAD_OVERFLOW = /(?:^|\b)(?:413(?:\s|:|$|\))|http\s*413\b|status(?:\s+code)?\s*413\b)|(?<![a-z0-9_])request_too_large(?![a-z0-9_])|\b(?:payload|request\s+entity|entity|request\s+body|body|content|upload)\s+(?:is\s+)?too\s+large\b|\bfailed\s+to\s+buffer\s+the\s+request\s+body\b|\b(?:body|payload|request|content)\s+size\b[^.\n;]{0,40}\b(?:exceed(?:s|ed)?|limit|too\s+large)\b|\b\d+(?:[.,]\d+)?\s*(?:bytes?|octets?|kib|mib|gib|kb|mb|gb|tb)\b/i
const PROMPT_TOKEN_OVERFLOW = /\b(?:prompt|input)\s+(?:is\s+)?too\s+long\b|\btoo\s+many\s+(?:input|prompt|context)\s+tokens\b|\b(?:context|prompt|input)\s+token\s+limit\s+exceeded\b/i

const RATE_UNIT_AFTER = /^\s*(?:tokens?\s+)?(?:per\s+(?:\d+\s+)?(?:sec(?:ond)?s?|min(?:ute)?s?|hrs?|hours?|days?|weeks?|months?|years?)|\/\s*(?:min|minute|sec|second|s|m|h|hr|hour|day|week|month|year)\b|\b(?:tpm|rpm|tpd|rpd)\b)/i
const NON_TOKEN_UNIT_AFTER = /^\s*(?:\)?\s*(?:bytes?|octets?|kib|mib|gib|kb|mb|gb|tb|characters?|chars?|codepoints?|words?|lines?|messages?|images?|files?|requests?|ms|sec(?:ond)?s?|min(?:ute)?s?)\b|b\b)/i
const NON_TOKEN_UNIT_IN_MATCH = /\b(?:bytes?|octets?|kib|mib|gib|kb|mb|gb|tb|characters?|chars?)\b/i
const RATE_LIMIT_TEXT = /\b(?:rate[\s_-]*limit|tpm|rpm|tpd|rpd|quota|usage\s+limit)\b/i
const OUTPUT_LIMIT_TEXT = /\b(?:output|completion|max[_\s-]?output|max[_\s-]?completion|max_tokens)\b/i
const HTTP_STATUS_TEXT = /\b(?:http(?:\/\d(?:\.\d)?)?\s+|status(?:\s+code)?\s*[:=]?\s*)([1-5]\d\d)\b|\b([1-5]\d\d)\s+status\s+code\b|(?:^|\n)\s*(429|413)\s*[:\-]/i

const CONTEXT_WINDOW_LIMIT_PATTERNS = [
  // Anthropic combined sum: "context [window|length|size|tokens] [limit]: 140000 + 65536 > 200000" -> capture 200000 (never 140000).
  { regex: /\bcontext(?:\s+(?:length|window|size|tokens?))?(?:\s+limit)?\s*(?:is|of|:|=|\()\s*[\d,]+\s*\+\s*[\d,]+\s*>\s*([\d,]+)/gi, contextAnchored: true },
  // Combined input+output ceilings (e.g. "accepts at most 1048576 combined input and output tokens").
  { regex: new RegExp(String.raw`\b(?:accepts?|allows?|supports?)\s+(?:at\s+most|up\s+to)\s+([\d,]+)\s+(?:combined|total)\s+${COMBINED_IO_PAIR}\s+tokens?\b`, 'gi'), contextAnchored: true },
  { regex: new RegExp(String.raw`${COMBINED_IO_TOKENS_SOURCE}\s+(?:limit|cap|maximum|max)\s*(?:is|of|:|=|\()\s*([\d,]+)`, 'gi'), contextAnchored: true },
  { regex: new RegExp(String.raw`${COMBINED_IO_TOKENS_SOURCE}\s*(?:is\s+)?(?:at\s+most|up\s+to)\s*([\d,]+)`, 'gi'), contextAnchored: true },
  { regex: new RegExp(String.raw`\b(?:limit|maximum|max|cap)\s*(?:is|of|:|=)\s*([\d,]+)\s+(?:combined|total)\s+${COMBINED_IO_PAIR}\s+tokens?\b`, 'gi'), contextAnchored: true },
  { regex: /(?:max(?:imum)?\s+)?context\s+(?:length|window|size)\s*(?:limit)?\s*(?:is|of|:|=|\()\s*([\d,]+)/gi, contextAnchored: true },
  { regex: /\btokens?\s*>\s*([\d,]+)\s*(?:max(?:imum)?|limit|tokens?)/gi, contextAnchored: false },
  { regex: /maximum\s+(?:number\s+of\s+)?(?:input\s+|prompt\s+|context\s+)?tokens?\s*(?:allowed|supported|permitted)?\s*(?:is|of|:|=|\()\s*([\d,]+)/gi, contextAnchored: false },
  { regex: /\bcontext(?:\s+tokens?)?\s+limit\s*(?:is|of|:|=|\()\s*([\d,]+)/gi, contextAnchored: true },
  { regex: /\b(?:(?:input|prompt)\s+)?tokens?\s+limit\s*(?:is|of|:|=|\()\s*([\d,]+)/gi, contextAnchored: false },
  { regex: /\b(?:input|prompt)\s+limit\s*(?:is|of|:|=|\()\s*([\d,]+)\s*\)?\s*tokens?\b/gi, contextAnchored: false },
  { regex: /\b(?:context|prompt|input|window)\b[^.\n;]{0,40}\blimit\s*(?:is|of|:|=)\s*([\d,]+)\s*tokens?\b/gi, contextAnchored: false },
]

const ANTHROPIC_COMBINED_SUM = /\b(?:input(?:\s+(?:length|tokens?))?|prompt(?:\s+(?:length|tokens?))?)\s+(?:and|\+|plus)\s+[`'"]?(?:max[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens)[`'"]?[^.\n;]{0,50}\bcontext(?:\s+(?:length|window|size|tokens?))?(?:\s+limit)?\s*(?:is|of|:|=|\()?\s*([\d,]+)\s*\+\s*([\d,]+)\s*>\s*([\d,]+)/gi
const OPENAI_COMBINED_BREAKDOWN = /\(\s*([\d,]+)\s+(?:(?:in\s+the|of(?:\s+text)?)\s+)?(?:messages?|prompt|input(?:\s+tokens?)?)\s*,\s*([\d,]+)\s+(?:(?:in\s+the|of)\s+)?(?:completion|output(?:\s+tokens?)?)\s*\)/gi
const REQUEST_INPUT_COUNT = /\b(?:your\s+)?(?:request|messages?|prompt)\s+(?:has|have|had|contains?|uses?|used|resulted\s+in|consists?\s+of|sent|provided|received|counted)\s+([\d,]+)\s+(?:input|prompt)\s+tokens?\b/gi
const REQUESTED_OUTPUT_TOKENS = /\b(?:asks?\s+for|requested|requesting)\s+([\d,]+)\s+(?:output|completion)\s+tokens?\b/gi
const COMBINED_MAX_TOKENS_VALUE = /[`'"]?(?:max[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens)[`'"]?(?:\s+or\s+[`'"]?(?:max[_\s-]?tokens|max[_\s-]?completion[_\s-]?tokens|max[_\s-]?output[_\s-]?tokens)[`'"]?)?\s*(?:is\s+too\s+(?:large|high|big)\s*[:=(]?|is|of|:|=|\()\s*([\d,]+)/gi

const CONTEXT_OVERFLOW_PATTERNS = [
  /(?:^|[^a-z0-9])context[\s_-](?:length|window|limit)[\s_-](?:exceed(?:ed|s)?|overflow(?:ed)?|limit[\s_-]exceeded)(?:$|[^a-z0-9])/i,
  /\b(?:maximum|max)(?:\s+(?:allowed|supported))?\s+context\s+(?:length|window)\b/i,
  /\b(?:prompt|input)\s+(?:is\s+)?too\s+long\b/i,
  /\btoo\s+many\s+(?:input|prompt|context)\s+tokens\b/i,
  /\b(?:context|prompt|input)\s+token\s+limit\s+exceeded\b/i,
  /\bexceed(?:s|ed)?\s+(?:the\s+)?(?:model(?:'s)?\s+)?(?:maximum\s+)?context\s+(?:length|window|limit)\b/i,
  /\bcontext\s+(?:length|window|size)\b[^.\n;]{0,40}\bexceed(?:s|ed)?\b/i,
  /\breduce\s+the\s+length\s+of\s+the\s+messages\b/i,
  new RegExp(String.raw`\b(?:accepts?|allows?|supports?)\s+(?:at\s+most|up\s+to)\s+[\d,]+\s+(?:combined|total)\s+${COMBINED_IO_PAIR}\s+tokens?\b`, 'i'),
  new RegExp(String.raw`${COMBINED_IO_TOKENS_SOURCE}[^.\n;]{0,60}\b(?:exceed(?:s|ed)?|overflow(?:s|ed)?|limit|maximum|max|cap|at\s+most|up\s+to)\b`, 'i'),
  new RegExp(String.raw`\b(?:limit|maximum|max|cap)\s*(?:is|of|:|=)\s*[\d,]+\s+(?:combined|total)\s+${COMBINED_IO_PAIR}\s+tokens?\b`, 'i'),
  COMBINED_SUBJECT_EXCEED,
]

const parsePositiveInt = (raw, min = 1) => {
  const value = Number(String(raw ?? '').replace(/,/g, ''))
  return Number.isInteger(value) && value >= min ? value : undefined
}

const clausePrefixBefore = (text, index) => {
  const start = Math.max(0, index - 40)
  const raw = text.slice(start, index)
  const breakAt = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(';'), raw.lastIndexOf('\n'))
  return breakAt >= 0 ? raw.slice(breakAt + 1) : raw
}

export function collectErrorMessages(errorOrFailure, fallbackMessage) {
  const messages = []
  if (typeof fallbackMessage === 'string' && fallbackMessage !== '') messages.push(fallbackMessage)
  if (errorOrFailure === undefined || errorOrFailure === null) return messages
  if (typeof errorOrFailure === 'string') {
    if (errorOrFailure !== '' && errorOrFailure !== fallbackMessage) messages.push(errorOrFailure)
    return messages
  }
  const seen = new Set()
  let current = errorOrFailure
  for (let depth = 0; current !== undefined && current !== null && depth < 8; depth += 1) {
    if (typeof current === 'object') {
      if (seen.has(current)) break
      seen.add(current)
    }
    const msg = typeof current === 'string'
      ? current
      : (typeof current?.message === 'string' ? current.message : (typeof current?.failure?.message === 'string' ? current.failure.message : ''))
    if (msg !== '' && !messages.includes(msg)) messages.push(msg)
    current = typeof current === 'object' ? (current.cause ?? current.failure?.cause) : undefined
  }
  return messages
}

export function httpStatusOfError(errorOrFailure, fallbackMessage) {
  if (errorOrFailure && typeof errorOrFailure === 'object') {
    const seen = new Set()
    let current = errorOrFailure
    for (let depth = 0; current !== undefined && current !== null && depth < 8; depth += 1) {
      if (typeof current === 'object') {
        if (seen.has(current)) break
        seen.add(current)
      }
      const status = current?.status ?? current?.statusCode ?? current?.failure?.status ?? current?.failure?.statusCode
      if (Number.isInteger(status) && status >= 100 && status <= 599) return status
      current = typeof current === 'object' ? (current.cause ?? current.failure?.cause) : undefined
    }
  }
  for (const msg of collectErrorMessages(errorOrFailure, fallbackMessage)) {
    const match = HTTP_STATUS_TEXT.exec(msg)
    const raw = match?.[1] ?? match?.[2] ?? match?.[3]
    if (raw !== undefined) return Number(raw)
  }
  return undefined
}

export function parseContextWindowLimit(message) {
  const text = String(message ?? '')
  if (text === '' || RATE_OR_QUOTA_LIMIT.test(text)) return undefined
  for (const { regex, contextAnchored } of CONTEXT_WINDOW_LIMIT_PATTERNS) {
    regex.lastIndex = 0
    for (const match of text.matchAll(regex)) {
      const parsed = parsePositiveInt(match[1], MIN_LEARNED_WINDOW)
      if (parsed === undefined) continue
      if (NON_TOKEN_UNIT_IN_MATCH.test(match[0])) continue
      const after = text.slice(match.index + match[0].length)
      if (/^\s*\+\s*[\d,]+\s*>/.test(after)) continue
      if (RATE_UNIT_AFTER.test(after) || NON_TOKEN_UNIT_AFTER.test(after)) continue
      const span = `${clausePrefixBefore(text, match.index)}${match[0]}`
      if (RATE_LIMIT_TEXT.test(span)) continue
      if (!contextAnchored && OUTPUT_LIMIT_TEXT.test(span)) continue
      return parsed
    }
  }
  return undefined
}

export function parseRequestInputTokens(message) {
  const text = String(message ?? '')
  if (text === '' || RATE_OR_QUOTA_LIMIT.test(text)) return undefined
  for (const regex of [ANTHROPIC_COMBINED_SUM, OPENAI_COMBINED_BREAKDOWN, REQUEST_INPUT_COUNT]) {
    regex.lastIndex = 0
    for (const match of text.matchAll(regex)) {
      const parsed = parsePositiveInt(match[1], 1)
      if (parsed !== undefined) return parsed
    }
  }
  return undefined
}

export function parseCombinedOutputReserve(message) {
  const text = String(message ?? '')
  if (text === '' || RATE_OR_QUOTA_LIMIT.test(text)) return undefined
  for (const regex of [ANTHROPIC_COMBINED_SUM, OPENAI_COMBINED_BREAKDOWN]) {
    regex.lastIndex = 0
    for (const match of text.matchAll(regex)) {
      const parsed = parsePositiveInt(match[2], 1)
      if (parsed !== undefined) return parsed
    }
  }
  const hasCombinedOrContext = COMBINED_IO_TOKENS_TERM.test(text) || parseContextWindowLimit(text) !== undefined
  if (hasCombinedOrContext) {
    REQUESTED_OUTPUT_TOKENS.lastIndex = 0
    for (const match of text.matchAll(REQUESTED_OUTPUT_TOKENS)) {
      const parsed = parsePositiveInt(match[1], 1)
      if (parsed !== undefined) return parsed
    }
  }
  if (parseContextWindowLimit(text) !== undefined && parseRequestInputTokens(text) !== undefined) {
    COMBINED_MAX_TOKENS_VALUE.lastIndex = 0
    for (const match of text.matchAll(COMBINED_MAX_TOKENS_VALUE)) {
      const parsed = parsePositiveInt(match[1], 1)
      if (parsed !== undefined) return parsed
    }
  }
  return undefined
}

export function isCombinedOverflowMessage(message) {
  const text = String(message ?? '')
  if (text === '' || RATE_OR_QUOTA_LIMIT.test(text) || isOutputConfigLimitMessage(text)) return false
  return COMBINED_IO_TOKENS_TERM.test(text)
    || COMBINED_SUBJECT_EXCEED.test(text)
    || parseCombinedOutputReserve(text) !== undefined
}

export function isOutputConfigLimitMessage(message) {
  const text = String(message ?? '')
  if (text === '' || RATE_OR_QUOTA_LIMIT.test(text)) return false
  const limit = parseContextWindowLimit(text)
  const reserve = parseCombinedOutputReserve(text)
  // If the requested output reservation alone exhausts (or leaves unusable room in)
  // the combined window, compacting input cannot recover the request.
  if (limit !== undefined && reserve !== undefined && (reserve >= limit || limit - reserve < MIN_LEARNED_WINDOW)) {
    return true
  }
  const rest = text.replace(COMBINED_IO_TOKENS_TERMS, ' ')
  if (!OUTPUT_CONFIG_LIMIT.test(rest)) return false
  if (STRICT_OUTPUT_PARAM_INVALID.test(rest)) return true
  if (COMBINED_SUBJECT_EXCEED.test(text)) return false
  const input = parseRequestInputTokens(text)
  if (limit !== undefined && input !== undefined && reserve !== undefined && input + reserve > limit) {
    return false
  }
  return true
}

export function isContextOverflowMessage(message) {
  const text = String(message ?? '')
  if (text === '' || RATE_OR_QUOTA_LIMIT.test(text) || isOutputConfigLimitMessage(text)) return false
  if (BYTE_PAYLOAD_LIMIT.test(text) && !/\btokens?\b/i.test(text)) return false
  return CONTEXT_OVERFLOW_PATTERNS.some(pattern => pattern.test(text))
}

export function hasRateOrOutputConfigRejection(errorOrFailure, fallbackMessage) {
  const messages = collectErrorMessages(errorOrFailure, fallbackMessage)
  if (httpStatusOfError(errorOrFailure, fallbackMessage) === 429) return true
  if (errorOrFailure && typeof errorOrFailure === 'object') {
    const seen = new Set()
    let current = errorOrFailure
    for (let depth = 0; current !== undefined && current !== null && depth < 8; depth += 1) {
      if (typeof current === 'object') {
        if (seen.has(current)) break
        seen.add(current)
      }
      const code = current?.code ?? current?.failure?.code
      if (code === 'RATE_LIMIT' || code === 'QUOTA') return true
      const status = current?.status ?? current?.statusCode ?? current?.failure?.status ?? current?.failure?.statusCode
      if (status === 429) return true
      const msg = typeof current === 'string'
        ? current
        : String(current?.message ?? current?.failure?.message ?? '')
      if (httpStatusOfError(current, msg) === 429) return true
      current = typeof current === 'object' ? (current.cause ?? current.failure?.cause) : undefined
    }
  }
  return messages.some(msg => RATE_OR_QUOTA_LIMIT.test(msg) || isOutputConfigLimitMessage(msg))
}

// Distinguishes genuine token/context-window overflow evidence from HTTP
// byte-size payload rejections and unrelated rate-limit, periodic-quota, or
// standalone/unrecoverable output-token configuration errors.
export function isTokenContextOverflow(errorOrFailure) {
  if (errorOrFailure === undefined || errorOrFailure === null) return false
  let sawContextCode = false
  let sawParsedLimit = false
  let sawClassifierMatch = false
  let sawPromptOverflow = false
  let sawTokenPromptOverflow = false
  let sawByteOr413 = false
  let sawNonContext = false
  const inspectMessage = (msg) => {
    if (msg === '') return
    if (BYTE_PAYLOAD_OVERFLOW.test(msg)) sawByteOr413 = true
    if (RATE_OR_QUOTA_LIMIT.test(msg) || isOutputConfigLimitMessage(msg)) {
      sawNonContext = true
      return
    }
    if (parseContextWindowLimit(msg) !== undefined) {
      sawParsedLimit = true
    } else if (isContextOverflowMessage(msg)) {
      sawClassifierMatch = true
      if (/\btokens?\b/i.test(msg)) sawTokenPromptOverflow = true
    } else if (PROMPT_TOKEN_OVERFLOW.test(msg)) {
      sawPromptOverflow = true
      sawTokenPromptOverflow = true
    }
  }
  if (typeof errorOrFailure === 'string') {
    if (httpStatusOfError(undefined, errorOrFailure) === 429) return false
    inspectMessage(errorOrFailure)
  } else {
    const seen = new Set()
    let current = errorOrFailure
    for (let depth = 0; current !== undefined && current !== null && depth < 8; depth += 1) {
      if (typeof current === 'object') {
        if (seen.has(current)) break
        seen.add(current)
      }
      const code = current?.code ?? current?.failure?.code
      if (code === 'RATE_LIMIT' || code === 'QUOTA') sawNonContext = true
      if (code === 'CONTEXT_WINDOW_EXCEEDED') sawContextCode = true
      const status = current?.status ?? current?.statusCode ?? current?.failure?.status ?? current?.failure?.statusCode
      if (status === 429) sawNonContext = true
      if (status === 413) sawByteOr413 = true
      const message = typeof current === 'string'
        ? current
        : String(current?.message ?? current?.failure?.message ?? '')
      if (httpStatusOfError(current, message) === 429) sawNonContext = true
      inspectMessage(message)
      current = typeof current === 'object' ? (current.cause ?? current.failure?.cause) : undefined
    }
  }
  if (sawNonContext) return false
  if (sawParsedLimit) return true
  if (sawByteOr413) return sawTokenPromptOverflow
  if (sawClassifierMatch || sawPromptOverflow) return true
  return sawContextCode
}

export function parseContextWindowLimitFromError(errorOrFailure, fallbackMessage) {
  for (const msg of collectErrorMessages(errorOrFailure, fallbackMessage)) {
    const parsed = parseContextWindowLimit(msg)
    if (parsed !== undefined) return parsed
  }
  return undefined
}

export function parseCombinedOutputReserveFromError(errorOrFailure, fallbackMessage) {
  for (const msg of collectErrorMessages(errorOrFailure, fallbackMessage)) {
    const parsed = parseCombinedOutputReserve(msg)
    if (parsed !== undefined) return parsed
  }
  return undefined
}

export function isCombinedOverflowError(errorOrFailure, fallbackMessage) {
  return collectErrorMessages(errorOrFailure, fallbackMessage).some(isCombinedOverflowMessage)
}
