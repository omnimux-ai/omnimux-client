// Adapted from DS Bot (https://github.com/Fei-Craft/DS-Bot)
// Licensed under the Apache License, Version 2.0 (see ./LICENSE and ./NOTICE).
// Apache-2.0 §4(b) modification notice (2026-12-25):
// - Replaced single LITERAL regex with deterministic two-phase scanner `collectLiteralSpans`
//   covering longer backtick/tilde line-start fences (ignoring inline `~~~` and deriving
//   closing prefix from opener), multi-backtick inline code spans (stopping before intermediate
//   fences), indented code blocks after blank lines, bare URLs (stopping before CJK full-width
//   punctuation, em-dash, and curly quotes, masked by code spans), and Markdown links (masked
//   by block spans while skipping matches whose delimiters overlap inline code spans).
//
// "@Name" is read by one rule everywhere: the group host picks who answers with it,
// and the client draws the same mentions in the bubbles, so what the user sees called
// is what gets called. Pure, so both sides import it.

export const ALL_WORDS = ['all', 'everyone', '所有人', '全体']
// The speaker names a group log and a Bot's own chat give the user ("User: …",
// "You: …"). A Bot with one of them would read as the user.
export const USER_NAMES = ['user', 'you']
// The name a group log line goes by. A Bot named before such names were refused still
// never reads as the user.
export const speakerOf = line => (line.botId !== undefined && USER_NAMES.includes(String(line.who ?? '').trim().toLowerCase()) ? `Bot "${line.who}"` : line.who)
// A letter, digit, "_" or "-" after a name means a longer word ("@Mi" in "@MiniMax"),
// and "/", "\" or a "." that goes on into a word mean a path: DSH writes a file
// reference as "@docs/guide.md", which must not call a Bot named Docs. A letter,
// digit, "_", "." or "/" before "@" means an address ("a@b", "medium.com/@Writer").
const NAME_GOES_ON = /^(?:[a-z0-9_\-/\\]|\.[a-z0-9_-])/i
const ADDRESS_BEFORE = /[a-z0-9_./]/i
const FENCE_OPEN_RE = /^([ \t]{0,3}|[ \t]*(?:>|[-*+]|\d+[.)])[ \t]+)(`{3,}|~{3,})(.*)$/
const BLANK_LINE_RE = /^[ \t]*\r?$/
const INDENTED_CODE_RE = /^(?: {4}|\t)/
const MARKDOWN_LINK_RE = /\[([^\]\n]*)\]\(([^)\s]*(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?)\)/g
const BARE_URL_RE = /https?:\/\/[^\s<>"'`\u2014\u2018\u2019\u201c\u201d\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/gi
const TRAILING_URL_PUNCT_RE = /[.,;:!?)\]]$/

function matchFenceOpen(lineText) {
  const match = FENCE_OPEN_RE.exec(lineText)
  if (!match) return null
  const prefix = match[1]
  const marker = match[2]
  const info = match[3] ?? ''
  if (marker[0] === '`' && info.includes('`')) return null
  return { prefix, fenceChar: marker[0], fenceLen: marker.length }
}

function closePrefixPattern(prefix) {
  if (prefix.includes('>')) return '[ \\t]*>[ \\t]*'
  if (/[-*+]|\d/.test(prefix)) return '(?:[ \\t]{0,3}|[ \\t]*(?:[-*+]|\\d+[.)])[ \\t]+)'
  return '[ \\t]{0,3}'
}

function splitLinesWithOffsets(value) {
  const lines = []
  let pos = 0
  const len = value.length
  while (pos < len) {
    const nl = value.indexOf('\n', pos)
    const end = nl === -1 ? len : nl
    lines.push({ start: pos, end, next: nl === -1 ? len : nl + 1, text: value.slice(pos, end) })
    pos = nl === -1 ? len : nl + 1
  }
  return lines
}

function maskSpans(text, spans) {
  if (spans.length === 0) return text
  const chars = text.split('')
  for (const span of spans) {
    const start = Math.max(0, span.start)
    const end = Math.min(chars.length, span.end)
    for (let idx = start; idx < end; idx += 1) chars[idx] = '\n'
  }
  return chars.join('')
}

function collectLiteralSpans(value) {
  const len = value.length
  if (len === 0) return []
  const blockSpans = []
  const inlineCodeSpans = []
  const lines = splitLinesWithOffsets(value)
  let i = 0
  let prevBlank = true
  let prevIndentCode = false
  let seenNonBlank = false

  // Phase 1: block fences, indented code blocks, and multi-backtick inline code spans.
  while (i < lines.length) {
    const line = lines[i]
    const isBlank = BLANK_LINE_RE.test(line.text)

    // 1. Line-start fenced code blocks (backticks with no backtick in info string, or tildes).
    const fenceOpen = matchFenceOpen(line.text)
    if (fenceOpen) {
      const openStart = line.start
      let closeEnd = len
      const closeRe = new RegExp(`^${closePrefixPattern(fenceOpen.prefix)}\\${fenceOpen.fenceChar}{${fenceOpen.fenceLen},}[ \\t]*\\r?$`)
      let j = i + 1
      while (j < lines.length) {
        if (closeRe.test(lines[j].text)) {
          closeEnd = lines[j].next
          i = j + 1
          break
        }
        j += 1
      }
      if (j === lines.length) i = lines.length
      blockSpans.push({ start: openStart, end: closeEnd })
      prevBlank = false
      prevIndentCode = false
      seenNonBlank = true
      continue
    }

    // 2. Indented code blocks (4+ spaces or leading tab), only after a blank line or another indented code line.
    if (!isBlank && seenNonBlank && INDENTED_CODE_RE.test(line.text) && (prevBlank || prevIndentCode)) {
      blockSpans.push({ start: line.start, end: line.next })
      prevBlank = false
      prevIndentCode = true
      i += 1
      continue
    }

    // 3. Multi-backtick inline code spans (may span single newlines, never cross a blank line).
    let scanStart = line.start
    while (true) {
      const curLine = lines[i]
      let cursor = scanStart
      let jumpedLine = false
      while (cursor < curLine.end) {
        if (value[cursor] !== '`') {
          cursor += 1
          continue
        }
        let openEnd = cursor
        while (openEnd < curLine.end && value[openEnd] === '`') openEnd += 1
        const tickCount = openEnd - cursor
        let scan = openEnd
        let closeEnd = -1
        while (scan < len) {
          if (value[scan] === '\n') {
            const nextNl = value.indexOf('\n', scan + 1)
            const nextLine = value.slice(scan + 1, nextNl === -1 ? len : nextNl)
            if (BLANK_LINE_RE.test(nextLine)) break
            const nextFence = matchFenceOpen(nextLine)
            if (nextFence && (nextFence.fenceChar !== '`' || nextFence.fenceLen !== tickCount)) break
          }
          if (value[scan] === '`') {
            let runEnd = scan
            while (runEnd < len && value[runEnd] === '`') runEnd += 1
            if (runEnd - scan === tickCount) {
              closeEnd = runEnd
              break
            }
            scan = runEnd
            continue
          }
          scan += 1
        }
        if (closeEnd !== -1) {
          inlineCodeSpans.push({ start: cursor, end: closeEnd })
          if (closeEnd > curLine.end) {
            while (i + 1 < lines.length && lines[i].end < closeEnd) i += 1
            scanStart = closeEnd
            jumpedLine = true
            break
          }
          cursor = closeEnd
          continue
        }
        cursor = openEnd
      }
      if (!jumpedLine) break
    }

    prevBlank = isBlank
    prevIndentCode = false
    if (!isBlank) seenNonBlank = true
    i += 1
  }

  // Phase 2: bare URLs (masked by blocks + inline code) and Markdown links (masked by blocks only,
  // skipping link matches whose syntax delimiters fall inside inline code spans).
  const linkAndUrlSpans = []
  const urlHaystack = maskSpans(value, [...blockSpans, ...inlineCodeSpans])
  BARE_URL_RE.lastIndex = 0
  let urlMatch
  while ((urlMatch = BARE_URL_RE.exec(urlHaystack)) !== null) {
    let raw = urlMatch[0]
    while (raw.length > 0 && TRAILING_URL_PUNCT_RE.test(raw)) {
      raw = raw.slice(0, -1)
    }
    if (raw.length > 0) {
      linkAndUrlSpans.push({ start: urlMatch.index, end: urlMatch.index + raw.length })
    }
  }

  const linkHaystack = maskSpans(value, blockSpans)
  MARKDOWN_LINK_RE.lastIndex = 0
  let linkMatch
  while ((linkMatch = MARKDOWN_LINK_RE.exec(linkHaystack)) !== null) {
    const openBracket = linkMatch.index
    const closeBracket = linkMatch.index + 1 + linkMatch[1].length
    const closeParen = linkMatch.index + linkMatch[0].length - 1
    const delimHitsCode = [openBracket, closeBracket, closeBracket + 1, closeParen]
      .some(pos => overlaps(inlineCodeSpans, pos, pos + 1))
    if (!delimHitsCode) {
      linkAndUrlSpans.push({ start: openBracket, end: closeParen + 1 })
    }
  }

  return [...blockSpans, ...inlineCodeSpans, ...linkAndUrlSpans]
}

const fitsAt = (text, at, word) => text.slice(at, at + word.length).toLowerCase() === word.toLowerCase()
  && !NAME_GOES_ON.test(text.slice(at + word.length))
const overlaps = (spans, start, end) => spans.some(span => start < span.end && span.start < end)

// What a Bot may be named: something "@" can call without a second reading.
export function nameProblem(name) {
  const text = String(name ?? '').trim()
  if (text === '') return 'A Bot needs a name'
  if (/[@`\r\n]/.test(text)) return 'A Bot name cannot contain @, ` or a line break'
  if (ALL_WORDS.includes(text.toLowerCase())) return `"${text}" calls everyone in a group, so it cannot be a Bot name`
  if (USER_NAMES.includes(text.toLowerCase())) return `"${text}" stands for the user in a chat, so it cannot be a Bot name`
  return undefined
}

// DSH writes each referenced conversation into the message once as "@label"; that one
// occurrence per listed label is a reference, not a call. Longest labels go first so
// "@K notes" is never read as the label "K".
export function referenceSpans(text, labels = []) {
  const spans = []
  for (const label of [...labels].sort((a, b) => b.length - a.length)) {
    const mention = `@${label}`
    for (let at = text.indexOf(mention); at !== -1; at = text.indexOf(mention, at + 1)) {
      const end = at + mention.length
      if ((at > 0 && ADDRESS_BEFORE.test(text[at - 1])) || NAME_GOES_ON.test(text.slice(end)) || overlaps(spans, at, end)) continue
      spans.push({ start: at, end, label })
      break
    }
  }
  return spans.sort((a, b) => a.start - b.start)
}

// Every "@Name" and "@all" outside code, links and references, in order. Longest names
// match first, so "@新 Bot 2" is never "@新 Bot"; a name may hold spaces.
export function mentionSpans(text, bots, { references = [] } = {}) {
  const value = String(text ?? '')
  const skip = [
    ...collectLiteralSpans(value),
    ...referenceSpans(value, references),
  ]
  const byLength = bots.filter(bot => bot?.name).sort((a, b) => b.name.length - a.name.length)
  const spans = []
  for (let at = value.indexOf('@'); at !== -1; at = value.indexOf('@', at + 1)) {
    if ((at > 0 && ADDRESS_BEFORE.test(value[at - 1])) || overlaps(skip, at, at + 1)) continue
    const bot = byLength.find(candidate => fitsAt(value, at + 1, candidate.name))
    const all = bot ? undefined : ALL_WORDS.find(word => fitsAt(value, at + 1, word))
    if (!bot && !all) continue
    const end = at + 1 + (bot ? bot.name.length : all.length)
    spans.push(bot ? { start: at, end, bot } : { start: at, end, all: true })
    at = end - 1
  }
  return spans
}
