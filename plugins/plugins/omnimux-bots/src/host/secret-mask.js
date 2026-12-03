// Credential detection and masking helper for omnimux-bots memory and chat index.

const VISIBLE_PREFIX_CHARS = 8
const WORD_CHAR = /[A-Za-z0-9_]/
const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----/g
const PEM_END_RE = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/g
const URL_CRED_RE = /([a-z][a-z0-9+.-]{1,15}:\/\/[^\s/:@?#]{0,256}:)([^\s/@?#]+)@/g

const TOKEN_PATTERNS = [
  { kind: 'token', re: /sk-[A-Za-z0-9_-]{20,}/g, check: raw => /\d/.test(raw.slice(0, 256)) },
  { kind: 'token', re: /AIza[A-Za-z0-9_-]{35}/g },
  { kind: 'token', re: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}/g },
  { kind: 'token', re: /github_pat_[A-Za-z0-9_]{22,}/g },
  { kind: 'token', re: /glpat-[A-Za-z0-9_-]{20,}/g },
  { kind: 'token', re: /npm_[A-Za-z0-9]{36,}/g },
  { kind: 'token', re: /hf_[A-Za-z0-9]{30,}/g },
  { kind: 'token', re: /(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9_])/g },
  { kind: 'token', re: /LTAI[A-Za-z0-9]{12,20}(?![A-Za-z0-9_])/g },
  { kind: 'token', re: /AKID[A-Za-z0-9]{28,36}(?![A-Za-z0-9_])/g },
  { kind: 'token', re: /xox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: 'token', re: /(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: 'token', re: /whsec_[A-Za-z0-9]{24,}/g },
  { kind: 'jwt', re: /eyJ[A-Za-z0-9_-]{8,2048}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
]

function maskAllCodePoints(value) {
  let out = ''
  for (const ch of value) {
    out += (ch === '\n' || ch === '\r') ? ch : '*'
  }
  return out
}

function maskPrefixedToken(raw, visible = VISIBLE_PREFIX_CHARS) {
  let kept = ''
  let stars = ''
  let count = 0
  for (const ch of raw) {
    if (count < visible) {
      kept += ch
      count += 1
    } else {
      stars += (ch === '\n' || ch === '\r') ? ch : '*'
    }
  }
  return kept + stars
}

function maskPrivateKeyBlock(raw) {
  PEM_BEGIN_RE.lastIndex = 0
  const begin = PEM_BEGIN_RE.exec(raw)
  if (!begin) return maskAllCodePoints(raw)
  const bodyStart = begin.index + begin[0].length
  PEM_END_RE.lastIndex = bodyStart
  const end = PEM_END_RE.exec(raw)
  const bodyEnd = end ? end.index : raw.length
  return raw.slice(0, bodyStart) + maskAllCodePoints(raw.slice(bodyStart, bodyEnd)) + raw.slice(bodyEnd)
}

function maskSpan(raw, kind) {
  if (kind === 'private-key') return maskPrivateKeyBlock(raw)
  if (kind === 'url-password') return maskAllCodePoints(raw)
  return maskPrefixedToken(raw)
}

export function detectSecrets(text) {
  if (typeof text !== 'string' || text.length < 10) return []
  const rawSpans = []

  PEM_BEGIN_RE.lastIndex = 0
  let pem
  while ((pem = PEM_BEGIN_RE.exec(text)) !== null) {
    const start = pem.index
    const afterBegin = start + pem[0].length
    PEM_END_RE.lastIndex = afterBegin
    const closing = PEM_END_RE.exec(text)
    const end = closing ? closing.index + closing[0].length : text.length
    rawSpans.push({ start, end, kind: 'private-key' })
    PEM_BEGIN_RE.lastIndex = end
  }

  URL_CRED_RE.lastIndex = 0
  let urlMatch
  while ((urlMatch = URL_CRED_RE.exec(text)) !== null) {
    const fullStart = urlMatch.index
    if (fullStart > 0 && WORD_CHAR.test(text[fullStart - 1])) continue
    const pwStart = fullStart + urlMatch[1].length
    const pwEnd = pwStart + urlMatch[2].length
    if (pwEnd > pwStart) rawSpans.push({ start: pwStart, end: pwEnd, kind: 'url-password' })
  }

  for (const { kind, re, check } of TOKEN_PATTERNS) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(text)) !== null) {
      const start = m.index
      if (start > 0 && WORD_CHAR.test(text[start - 1])) continue
      const raw = m[0]
      if (check && !check(raw)) continue
      rawSpans.push({ start, end: start + raw.length, kind })
    }
  }

  if (rawSpans.length === 0) return []
  rawSpans.sort((a, b) => (a.start - b.start) || (b.end - a.end))

  const merged = []
  for (const span of rawSpans) {
    const prev = merged.at(-1)
    if (prev && span.start < prev.end) {
      if (span.end > prev.end) prev.end = span.end
      continue
    }
    merged.push({ ...span })
  }

  return merged.map((span) => {
    const raw = text.slice(span.start, span.end)
    const masked = maskSpan(raw, span.kind)
    return { ...span, raw, masked, key: `${span.start}:${raw}` }
  })
}

export function redactSecretsForLog(text) {
  if (typeof text !== 'string' || text === '') return ''
  const spans = detectSecrets(text)
  if (spans.length === 0) return text
  let out = ''
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) out += text.slice(cursor, span.start)
    out += span.raw.startsWith('sk-') ? 'sk-[hidden]' : '[hidden]'
    cursor = span.end
  }
  if (cursor < text.length) out += text.slice(cursor)
  return out
}
