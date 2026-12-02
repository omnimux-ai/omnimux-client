/**
 * Parse and manipulate `@image N` / `@图 N` mentions inside motion & recreate prompts.
 */

export const MENTION_TOKEN_RE = /(?:@image\s*(\d+)|@图\s*(\d+))/gi

export function parseMentions(text) {
  const matches = []
  const source = String(text || '')
  let m
  const re = new RegExp(MENTION_TOKEN_RE.source, 'gi')
  while ((m = re.exec(source)) !== null) {
    const rawIndex = m[1] || m[2]
    const index = Number.parseInt(rawIndex, 10)
    if (!Number.isFinite(index) || index < 1) continue
    matches.push({
      raw: m[0],
      index,
      start: m.index,
      end: m.index + m[0].length,
    })
  }
  return matches
}

export function normalizeMentions(text, maxIndex = 4) {
  const source = String(text || '')
  const invalid = []
  for (const hit of parseMentions(source)) {
    if (hit.index < 1 || hit.index > maxIndex) {
      invalid.push(hit.raw)
    }
  }
  return {
    valid: invalid.length === 0,
    invalid,
    mentions: parseMentions(source),
  }
}

export function insertMentionToken(text, cursorPos, imageIndex, locale = 'zh') {
  const source = String(text || '')
  const pos = typeof cursorPos === 'number' && cursorPos >= 0 && cursorPos <= source.length
    ? cursorPos
    : source.length
  const token = locale.startsWith('zh') ? `@图 ${imageIndex}` : `@image ${imageIndex}`
  const before = source.slice(0, pos)
  const after = source.slice(pos)
  const needLeadSpace = before.length > 0 && !/\s$/.test(before) && !before.endsWith('@')
  const cleanBefore = before.endsWith('@') ? before.slice(0, -1) : before
  const lead = needLeadSpace ? ' ' : ''
  const trail = after.startsWith(' ') || after.length === 0 ? (after.length === 0 ? ' ' : '') : ' '
  const inserted = `${cleanBefore}${lead}${token}${trail}${after}`
  return {
    text: inserted,
    cursorPos: cleanBefore.length + lead.length + token.length + trail.length,
  }
}
