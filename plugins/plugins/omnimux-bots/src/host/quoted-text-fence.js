// Quoting untrusted text in prompts with dynamically sized angle-bracket fences
// so embedded content cannot close the fence and smuggle instructions.

export function fenceNeed(text) {
  let longest = 0
  for (const match of String(text ?? '').matchAll(/[<>]+/g)) {
    if (match[0].length > longest) longest = match[0].length
  }
  return longest
}

export function fenceLengthOf(text) {
  return Math.max(3, fenceNeed(text) + 1)
}

export function fenceQuotedText(text, label) {
  const body = String(text ?? '')
  const length = fenceLengthOf(body)
  const note = String(label ?? '').replace(/[[\]<>\r\n]/g, ' ').replace(/\s+/g, ' ').trim()
  return `${'<'.repeat(length)}${note === '' ? '' : ` ${note}`}\n${body}\n${'>'.repeat(length)}`
}

export function inlineUntrusted(raw, maxLen = 200) {
  const clean = String(raw ?? '')
    .normalize('NFKC')
    .replace(/[[\]\r\n]/g, ' ')
    .replace(/[\t\v\f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/g, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, ch => (ch === '\u200c' || ch === '\u200d' ? ch : ''))
    .replace(/\s+/g, ' ')
    .trim()
  if (clean.length <= maxLen) return clean
  let out = ''
  let used = 0
  for (const point of clean) {
    if (used + point.length > Math.max(0, maxLen - 1)) break
    out += point
    used += point.length
  }
  return `${out}…`
}
