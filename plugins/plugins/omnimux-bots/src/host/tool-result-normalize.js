/**
 * Lossless ingestion-time normalization of model-facing tool result text blocks.
 * Hooks DSH `tools/post-execute` so raw `result.value` stays untouched while
 * ANSI escapes, coherent carriage-return progress frames, repeated log lines,
 * and insignificant pretty-printed JSON whitespace do not bloat prompts.
 */

const SHELL_TOOLS = new Set([
  'bash',
  'pwsh',
  'vault_shell',
  'terminal_read',
  'terminal_send',
])

const EXACT_TEXT_TOOLS = new Set([
  'read',
  'read_image',
  'write',
  'edit',
  'apply_patch',
  'skill',
  'read_own_chat',
  'read_group_chat',
  'omnimux_bot_read_own_chat',
  'omnimux_bot_group_read',
  'run_code',
  'wait_for_script',
  'ask_user',
  'show_view',
])

const ANSI_ESCAPE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g
const SGR_COUPLED_EL_RE = /\x1b\[[0-9;]*m\x1b\[K/g
const ANSI_PROGRESS_CTRL_RE = /\r[ \t]*\x1b\[\d*[KJG]|\x1b\[\d*[KJG][ \t]*\r/
const BRAILLE_WORD_RE = /[\u2800-\u28ff]{2,}/
const BRAILLE_SPINNER_TOKEN_RE = /(?:^|\s)([\u2800-\u28ff])(?=\s|$)/g
const BRACKET_BAR_RE = /\[([=#\-.\s>]{3,})\]/
const PERCENT_RE = /(\d+(?:\.\d+)?)\s*%/
const TQDM_FRAME_RE = /^([^[\r\n]*?:\s*)?(\d+(?:\.\d+)?)([a-zA-Z]*)\s*\[(\d{1,2}:\d{2}(?::\d{2})?)(?:<\d{1,2}:\d{2}(?::\d{2})?)?,\s*\d+(?:\.\d+)?\s*(?:([a-zA-Z]+)\/s|s\/([a-zA-Z]+))\]\s*$/

const MIN_JSON_CHARS = 256
const MIN_SAVED_CHARS = 64
const MIN_REPEAT_RUN = 5
const BLANK_FLOOD_THRESHOLD = 6

const DEC_BYTE_SCALE = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }
const BIN_BYTE_SCALE = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 }
const SI_COUNT_SCALE = { k: 1e3, M: 1e6, G: 1e9, T: 1e12 }

function normalizeTqdmUnit(value, unit) {
  if (unit === 'B') return { family: 'bytes-any', scaled: value }
  if (Object.hasOwn(DEC_BYTE_SCALE, unit)) return { family: 'bytes-dec', scaled: value * DEC_BYTE_SCALE[unit] }
  if (Object.hasOwn(BIN_BYTE_SCALE, unit)) return { family: 'bytes-bin', scaled: value * BIN_BYTE_SCALE[unit] }
  if (Object.hasOwn(SI_COUNT_SCALE, unit)) return { family: 'count', scaled: value * SI_COUNT_SCALE[unit] }
  if (unit === '') return { family: 'count', scaled: value }
  return { family: unit, scaled: value }
}

function normalizeRateFamily(unit) {
  if (unit === 'B') return 'bytes-any'
  if (Object.hasOwn(DEC_BYTE_SCALE, unit)) return 'bytes-dec'
  if (Object.hasOwn(BIN_BYTE_SCALE, unit)) return 'bytes-bin'
  if (Object.hasOwn(SI_COUNT_SCALE, unit)) return 'count'
  return unit
}

function compatibleUnitFamilies(a, b) {
  if (a === b) return true
  return (a === 'bytes-any' && (b === 'bytes-dec' || b === 'bytes-bin'))
    || (b === 'bytes-any' && (a === 'bytes-dec' || a === 'bytes-bin'))
}

function parseElapsedSeconds(clock) {
  const parts = clock.split(':').map(Number)
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  return Number.NaN
}

function parseTqdmFrame(frame) {
  const match = TQDM_FRAME_RE.exec(frame.trim())
  if (!match) return undefined
  const label = (match[1] ?? '').trim()
  const count = Number(match[2])
  const { family: countFamily, scaled } = normalizeTqdmUnit(count, match[3] ?? '')
  const elapsedSec = parseElapsedSeconds(match[4])
  const rateFamily = normalizeRateFamily(match[5] ?? match[6] ?? '')
  if (!Number.isFinite(scaled) || !Number.isFinite(elapsedSec)) return undefined
  if (!compatibleUnitFamilies(countFamily, rateFamily)) return undefined
  return { label, family: countFamily === 'bytes-any' ? rateFamily : countFamily, scaled, elapsedSec }
}

function looksLikeProgressSequence(frames) {
  const nonEmpty = frames.map(item => item.trim()).filter(Boolean)
  if (nonEmpty.length < 2) return false
  const tqdmFrames = nonEmpty.map(parseTqdmFrame)
  if (tqdmFrames.every(Boolean)) {
    const first = tqdmFrames[0]
    let coherent = true
    let moved = false
    for (let i = 1; i < tqdmFrames.length; i += 1) {
      const prev = tqdmFrames[i - 1]
      const cur = tqdmFrames[i]
      if (cur.label !== first.label || !compatibleUnitFamilies(prev.family, cur.family)) {
        coherent = false
        break
      }
      if (cur.scaled < prev.scaled || cur.elapsedSec < prev.elapsedSec) {
        coherent = false
        break
      }
      if (cur.scaled > prev.scaled || cur.elapsedSec > prev.elapsedSec) moved = true
    }
    if (coherent && moved) return true
  }

  const percents = nonEmpty.map(item => {
    const m = PERCENT_RE.exec(item)
    return m ? Number(m[1]) : Number.NaN
  })
  if (percents.every(Number.isFinite)) {
    let monotonic = true
    let moved = false
    for (let i = 1; i < percents.length; i += 1) {
      if (percents[i] < percents[i - 1] || percents[i] > 100) {
        monotonic = false
        break
      }
      if (percents[i] > percents[i - 1]) moved = true
    }
    if (monotonic && moved) return true
  }

  const bars = nonEmpty.map(item => BRACKET_BAR_RE.exec(item)?.[1])
  if (bars.every(Boolean)) {
    const templates = nonEmpty.map(item => item.replace(BRACKET_BAR_RE, '[]'))
    if (templates.every(t => t === templates[0]) && new Set(bars).size >= 2) return true
  }

  const spinnerGlyphs = nonEmpty.map(item => {
    if (BRAILLE_WORD_RE.test(item)) return undefined
    const hits = [...item.matchAll(BRAILLE_SPINNER_TOKEN_RE)].map(m => m[1])
    return hits.length === 1 ? hits[0] : undefined
  })
  if (spinnerGlyphs.every(Boolean) && new Set(spinnerGlyphs).size >= 2) {
    const templates = nonEmpty.map(item => item.replace(BRAILLE_SPINNER_TOKEN_RE, ' '))
    if (templates.every(t => t === templates[0])) return true
  }
  return false
}

export function stripAnsiAndProgress(text) {
  if (typeof text !== 'string' || text === '') return text
  const normalizedLines = text.replace(/\r\n/g, '\n').split('\n').map(rawLine => {
    if (!rawLine.includes('\r') && !rawLine.includes('\x1b')) return rawLine
    const lineWithoutSgrEl = rawLine.replace(SGR_COUPLED_EL_RE, '')
    const hasProgressCtrl = ANSI_PROGRESS_CTRL_RE.test(lineWithoutSgrEl)
    const stripped = rawLine.replace(ANSI_ESCAPE_RE, '')
    if (!stripped.includes('\r')) return stripped
    const frames = stripped.split('\r')
    if (hasProgressCtrl || looksLikeProgressSequence(frames)) {
      const kept = frames.filter(frame => frame !== '')
      return kept.length > 0 ? kept[kept.length - 1] : ''
    }
    return stripped
  })
  return normalizedLines.join('\n')
}

export function collapseRepeatedLines(text, minRepeats = MIN_REPEAT_RUN) {
  if (typeof text !== 'string' || text === '') return text
  const lines = text.split('\n')
  if (lines.length < Math.min(minRepeats, BLANK_FLOOD_THRESHOLD)) return text
  const out = []
  let i = 0
  while (i < lines.length) {
    const current = lines[i]
    let end = i + 1
    while (end < lines.length && lines[end] === current) end += 1
    const count = end - i
    if (current === '') {
      if (count >= BLANK_FLOOD_THRESHOLD) {
        out.push('')
        out.push(`[... ${count - 1} more blank lines ...]`)
      } else {
        for (let k = 0; k < count; k += 1) out.push(current)
      }
    } else if (count >= minRepeats) {
      out.push(current)
      out.push(`[... repeated ${count - 1} more times ...]`)
    } else {
      for (let k = 0; k < count; k += 1) out.push(current)
    }
    i = end
  }
  return out.join('\n')
}

/**
 * Strip only RFC 8259 insignificant whitespace outside JSON string literals.
 * Never re-serializes via JSON.stringify so 64-bit integers, arbitrary-precision
 * decimals, duplicate keys, and escape sequences stay byte-for-byte verbatim.
 */
function stripJsonWhitespace(json) {
  let out = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < json.length; i += 1) {
    const ch = json[i]
    if (inString) {
      out += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') continue
    out += ch
  }
  return out
}

export function compactPrettyJson(text) {
  if (typeof text !== 'string' || text.length < MIN_JSON_CHARS || !text.includes('\n')) return null
  const trimmed = text.trim()
  if (trimmed.length < MIN_JSON_CHARS) return null
  const first = trimmed[0]
  const last = trimmed[trimmed.length - 1]
  if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) return null
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const compact = stripJsonWhitespace(trimmed)
  if (compact.length > text.length * 0.9) return null
  return compact
}

export function normalizeToolResultContent(toolName, blocks, { isError = false } = {}) {
  if (typeof toolName !== 'string' || toolName === '' || EXACT_TEXT_TOOLS.has(toolName)) return null
  if (!Array.isArray(blocks) || blocks.length === 0) return null
  const isShell = SHELL_TOOLS.has(toolName)
  if (!isShell && isError) return null

  let saved = 0
  let changed = false
  const nextBlocks = blocks.map(block => {
    if (block === null || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') {
      return block
    }
    const raw = block.text
    let next = raw
    if (isShell) {
      next = collapseRepeatedLines(stripAnsiAndProgress(raw))
    } else {
      const compact = compactPrettyJson(raw)
      if (compact !== null) next = compact
    }
    if (next !== raw && next.length < raw.length) {
      saved += raw.length - next.length
      changed = true
      return { ...block, text: next }
    }
    return block
  })
  if (!changed || saved < MIN_SAVED_CHARS) return null
  return nextBlocks
}

export function installToolResultNormalizer(rt) {
  const { ctx } = rt
  if (typeof ctx?.on !== 'function') return () => {}
  return ctx.on('tools/post-execute', async function normalizeBotToolResult(exec, result, next) {
    const decision = await next()
    if (decision?.kind !== 'accept' || Object.hasOwn(decision, 'value')) return decision
    if (exec?.parent !== undefined) return decision
    const sid = exec?.agent?.session?.id ?? exec?.agent?.id
    if (sid === undefined || !rt.isBotSession?.(sid) || rt.contextRuntime?.isLocal?.(exec.agent?.session ?? sid) === true) {
      return decision
    }
    const blocks = decision.content ?? result?.content
    const normalized = normalizeToolResultContent(exec.name, blocks, { isError: result?.isError === true })
    if (normalized === null) return decision
    return { ...decision, content: normalized }
  })
}
