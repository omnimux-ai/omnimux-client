/**
 * Shared browser/host Markdown plain-text preview cleaner and UTF-16 surrogate-safe slicer.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

const SENTINELS = new Set(['[PASS]', '[Stopped]', '[SILENT]'])
const OPEN_MARK = String.fromCharCode(1)
const CLOSE_MARK = String.fromCharCode(2)
const CODE_PLACEHOLDER_RE = new RegExp(`${OPEN_MARK}(\\d+)${CLOSE_MARK}`, 'g')
const PLACEHOLDER_CONTROL_RE = new RegExp(`[${OPEN_MARK}${CLOSE_MARK}]`, 'g')

const TABLE_DELIMITER_RE = /^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)*\s*\|?\s*$/
const LEADING_QUOTE_RE = /^(?:>+\s*)+/
const LEADING_HEADING_OR_LIST_RE = /^(?:#{1,6}|[-*+]|\d+[.)])\s+/
const LEADING_CHECKBOX_RE = /^\[[ xX]\]\s+/
const FENCE_PREFIX_RE = /^([ \t]{0,3}(?:>[ \t]?)*)(`{3,}|~{3,})(.*)$/
const HTML_TAG_RE = /<[^>]{1,120}>/gu
const IMAGE_RE = /!\[([^\]]*)\]\([^)\n]*\)/g
const LINK_RE = /\[([^\]]+)\]\([^)\n]*\)/g
const BOLD_STAR_RE = new RegExp(
  String.raw`(^|[^\\*])\*\*(?=\S)(.+?\S)\*\*(?!\*)`,
  'gu',
)
const STRIKE_RE = new RegExp(
  String.raw`(^|[^\\~])~~(?=\S)(.+?\S)~~(?!~)`,
  'gu',
)
const DOUBLE_UNDERSCORE_RE = new RegExp(
  String.raw`(^|[^\p{L}\p{N}_\\])__([^_\n]+?)__(?![\p{L}\p{N}_])`,
  'gu',
)
const SINGLE_STAR_RE = new RegExp(
  String.raw`(^|[^\w*\\])\*(?=[\p{L}\p{N}${OPEN_MARK}])([^*]*?[^\s*/\\\p{Ps}])\*(?![\w*])`,
  'gu',
)
const SINGLE_UNDERSCORE_RE = new RegExp(
  String.raw`(^|[^\p{L}\p{N}_\\])_(?=[\p{L}\p{N}${OPEN_MARK}])([^_]*?[^\s_/\\\p{Ps}])_(?![\p{L}\p{N}_])`,
  'gu',
)

/** Slice at most `limit` UTF-16 code units without splitting a surrogate pair. */
export function sliceSafeText(text, limit) {
  const str = String(text ?? '')
  if (limit <= 0) return ''
  if (str.length <= limit) return str
  const last = str.charCodeAt(limit - 1)
  const next = str.charCodeAt(limit)
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    return str.slice(0, limit - 1)
  }
  return str.slice(0, limit)
}

function matchFenceDelimiter(line) {
  const match = FENCE_PREFIX_RE.exec(line)
  if (!match) return null
  const prefix = match[1]
  const marker = match[2]
  const rest = match[3] ?? ''
  // Single-line ```x``` (or ````x````) is inline code, not a fence opener.
  if (marker[0] === '`') {
    const closeRun = new RegExp(`(?<!\`)${marker}(?!\`)`)
    if (rest.includes('`') && closeRun.test(rest)) return null
    if (rest.includes('`')) return null
  }
  return {
    quoteDepth: (prefix.match(/>/g) ?? []).length,
    char: marker[0],
    len: marker.length,
  }
}

function isFenceClose(line, fence) {
  const re = new RegExp(`^[ \\t]{0,3}(?:>[ \\t]?){0,${fence.quoteDepth}}\\${fence.char}{${fence.len},}[ \\t]*$`)
  return re.test(line)
}

function stripInlineCommentsAndProtectCode(line, state, spans) {
  let out = ''
  let i = 0
  const len = line.length
  while (i < len) {
    if (state.inComment) {
      const closeAt = line.indexOf('-->', i)
      if (closeAt === -1) return ''
      state.inComment = false
      out += ' '
      i = closeAt + 3
      continue
    }
    const ch = line[i]
    if (ch === '`' && (i === 0 || line[i - 1] !== '\\')) {
      let openEnd = i
      while (openEnd < len && line[openEnd] === '`') openEnd += 1
      const tickCount = openEnd - i
      let scan = openEnd
      let closeStart = -1
      while (scan < len) {
        if (line[scan] === '`') {
          let runEnd = scan
          while (runEnd < len && line[runEnd] === '`') runEnd += 1
          if (runEnd - scan === tickCount) {
            closeStart = scan
            break
          }
          scan = runEnd
          continue
        }
        scan += 1
      }
      if (closeStart !== -1) {
        const inner = line.slice(openEnd, closeStart).replace(/^\s|\s$/g, '')
        const idx = spans.push(inner) - 1
        out += `${OPEN_MARK}${idx}${CLOSE_MARK}`
        i = closeStart + tickCount
        continue
      }
      out += line.slice(i, openEnd)
      i = openEnd
      continue
    }
    if (line.startsWith('<!--', i)) {
      const closeAt = line.indexOf('-->', i + 4)
      if (closeAt !== -1) {
        out += ' '
        i = closeAt + 3
        continue
      }
      state.inComment = true
      out += ' '
      return out
    }
    out += ch
    i += 1
  }
  return out
}

function isDunderMatch(body, matchEnd, fullText) {
  const after = fullText[matchEnd] ?? ''
  if (after === '.' || after === '/' || after === '\\') return true
  return /^[a-z][a-z0-9_]*$/.test(body)
}

function cleanProseLine(rawLine, state) {
  const spans = []
  const cleaned = stripInlineCommentsAndProtectCode(rawLine, state, spans)
  const trimmed = cleaned.trim()
  if (!trimmed) return ''
  if (TABLE_DELIMITER_RE.test(trimmed)) return ''

  let line = cleaned.replace(LEADING_QUOTE_RE, '')
  line = line.replace(LEADING_HEADING_OR_LIST_RE, '')
  line = line.replace(LEADING_CHECKBOX_RE, '')

  // Normalize GFM table rows while keeping cell text readable.
  if (line.includes('|')) {
    const bare = line.trim()
    if (bare.startsWith('|') || bare.endsWith('|')) {
      line = bare.replace(/^\|+/, '').replace(/\|+$/, '').replace(/\|/g, ' ')
    } else if ((bare.match(/\|/g) ?? []).length >= 1) {
      line = bare.replace(/\|/g, ' ')
    }
  }

  line = line.replace(HTML_TAG_RE, ' ')
  line = line.replace(IMAGE_RE, '$1')
  line = line.replace(LINK_RE, '$1')
  line = line.replace(BOLD_STAR_RE, '$1$2')
  line = line.replace(STRIKE_RE, '$1$2')
  line = line.replace(DOUBLE_UNDERSCORE_RE, (full, lead, body, offset, src) => {
    const end = offset + full.length
    if (isDunderMatch(body, end, src)) return full
    return `${lead}${body}`
  })
  line = line.replace(SINGLE_STAR_RE, '$1$2')
  line = line.replace(SINGLE_UNDERSCORE_RE, '$1$2')

  // Restore inline code text verbatim without backticks.
  line = line.replace(CODE_PLACEHOLDER_RE, (_, idx) => spans[Number(idx)] ?? '')
  return line.replace(/\s+/gu, ' ').trim()
}

/**
 * Convert a Markdown message into a concise single-line plain-text preview
 * suitable for sidebar rows, preserving inline code text and dunder names.
 */
export function markdownPreviewText(raw, maxLen = 80) {
  const normalized = String(raw ?? '')
    .replace(PLACEHOLDER_CONTROL_RE, '')
    .replace(/\r\n?/g, '\n')
  if (!normalized.trim()) return ''

  const lines = normalized.split('\n')
  const parts = []
  let fence = null
  const commentState = { inComment: false }

  for (const rawLine of lines) {
    if (fence) {
      if (isFenceClose(rawLine, fence)) {
        fence = null
        continue
      }
      const codeLine = rawLine.replace(LEADING_QUOTE_RE, '').replace(/\s+/gu, ' ').trim()
      if (codeLine) parts.push(codeLine)
      continue
    }
    if (!commentState.inComment) {
      const opened = matchFenceDelimiter(rawLine)
      if (opened) {
        fence = opened
        continue
      }
    }
    const piece = cleanProseLine(rawLine, commentState)
    if (piece) parts.push(piece)
  }

  const collapsed = parts.join(' ').replace(/\s+/gu, ' ').trim()
  if (!collapsed || SENTINELS.has(collapsed)) return ''
  if (maxLen > 0 && collapsed.length > maxLen) {
    return maxLen > 3 ? `${sliceSafeText(collapsed, maxLen - 3)}...` : sliceSafeText(collapsed, maxLen)
  }
  return collapsed
}
