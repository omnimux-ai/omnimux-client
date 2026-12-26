const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g
const PLAIN_HOST_PORT_RE = /^(?:\[[^\]]+\]|[^:\s/@]+):(\d{1,5})$/
const IPV6_ENDPOINT_RE = /^(\[[^\]]+\]):(\d{1,5})(?::([^:]*):(.*))?$/
const HOST_PORT_AUTH_RE = /^([^:\s/@]+):(\d{1,5})(?::([^:]*):(.*))?$/
const SCHEME_PREFIX_RE = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i
const EMBEDDED_COUNTRY_RE = /(?:^|[-_])(?:region|country)[-_]([a-z]{2})(?:$|[-_])/i
const KV_LINE_RE = /^\s*([^:=：]+?)\s*[:=：]\s*(.+?)\s*$/

const KV_KEY_MAP = Object.freeze({
  host: 'host',
  hostname: 'host',
  server: 'host',
  ip: 'host',
  address: 'host',
  '主机': 'host',
  '地址': 'host',
  '服务器': 'host',
  port: 'port',
  '端口': 'port',
  username: 'username',
  user: 'username',
  account: 'username',
  '账号': 'username',
  '用户名': 'username',
  password: 'password',
  pass: 'password',
  pwd: 'password',
  '密码': 'password',
  protocol: 'protocol',
  scheme: 'protocol',
  type: 'protocol',
  kind: 'protocol',
  '协议': 'protocol',
  name: 'name',
  label: 'name',
  remark: 'name',
  note: 'name',
  '备注': 'name',
  '名称': 'name',
})

function cleanQuotes(raw) {
  return String(raw ?? '')
    .replace(/\ufeff/g, '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(CONTROL_CHARS_RE, '')
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function normalizeProtocol(raw, defaultProtocol = 'http') {
  if (!raw) return defaultProtocol
  const p = String(raw).trim().toLowerCase()
  if (p === 'socks5' || p === 'socks5h' || p === 'socks') return 'socks5'
  if (p === 'http' || p === 'https') return p
  throw new Error(`不支持的代理协议：${raw}（仅支持 HTTP、HTTPS、SOCKS5）`)
}

function normalizeHost(raw) {
  let host = String(raw ?? '').trim()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1).trim()
  }
  if (!host || /\s/.test(host) || /[/@]/.test(host)) {
    throw new Error('代理主机格式无效')
  }
  return host
}

function formatHostForUri(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
}

function normalizePort(raw) {
  const s = String(raw ?? '').trim()
  if (!/^\d{1,5}$/.test(s)) {
    throw new Error('代理端口必须是 1 到 65535 的整数')
  }
  const num = Number.parseInt(s, 10)
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error('代理端口范围必须在 1 到 65535 之间')
  }
  return num
}

function inferLabelFromProxy(proxy, explicitName = '') {
  const cleanExplicit = String(explicitName || '').trim()
  if (cleanExplicit) return cleanExplicit
  const match = String(proxy.username || '').match(EMBEDDED_COUNTRY_RE)
  if (match) {
    return `${match[1].toUpperCase()} ${proxy.host}:${proxy.port}`
  }
  return `${proxy.host}:${proxy.port}`
}

function tokenizeShellWords(input) {
  const tokens = []
  let i = 0
  const s = input.trim()
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i += 1
    if (i >= s.length) break
    let tok = ''
    let quote = ''
    while (i < s.length) {
      const ch = s[i]
      if (quote) {
        if (ch === '\\' && quote === '"' && i + 1 < s.length) {
          tok += s[i + 1]
          i += 2
          continue
        }
        if (ch === quote) {
          quote = ''
          i += 1
          continue
        }
        tok += ch
        i += 1
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        i += 1
        continue
      }
      if (ch === '\\' && i + 1 < s.length) {
        tok += s[i + 1]
        i += 2
        continue
      }
      if (/\s/.test(ch)) break
      tok += ch
      i += 1
    }
    if (tok) tokens.push(tok)
  }
  return tokens
}

function parseEndpointToken(rawToken, defaultProtocol = 'http') {
  const raw = String(rawToken || '').trim()
  if (!raw) throw new Error('代理地址为空')
  let protocol = defaultProtocol
  let rest = raw
  const schemeMatch = SCHEME_PREFIX_RE.exec(raw)
  if (schemeMatch) {
    protocol = normalizeProtocol(schemeMatch[1], defaultProtocol)
    rest = schemeMatch[2].replace(/\/+$/, '')
  }

  let hostRaw = ''
  let portRaw = ''
  let username = null
  let password = null

  if (rest.includes('@')) {
    // Split on the LAST `@` so raw `@` inside passwords before `@host:port` stays intact.
    const idx = rest.lastIndexOf('@')
    const left = rest.slice(0, idx)
    const right = rest.slice(idx + 1)
    let credPart = ''
    let hostPortPart = ''
    if (PLAIN_HOST_PORT_RE.test(right)) {
      credPart = left
      hostPortPart = right
    } else if (PLAIN_HOST_PORT_RE.test(left)) {
      hostPortPart = left
      credPart = right
    } else {
      throw new Error('代理地址格式无效，请检查主机与端口')
    }
    if (credPart.includes(':')) {
      const sep = credPart.indexOf(':')
      username = safeDecode(credPart.slice(0, sep))
      password = safeDecode(credPart.slice(sep + 1))
    } else {
      username = safeDecode(credPart)
      password = ''
    }
    const colon = hostPortPart.lastIndexOf(':')
    hostRaw = hostPortPart.slice(0, colon)
    portRaw = hostPortPart.slice(colon + 1)
  } else {
    const v6 = IPV6_ENDPOINT_RE.exec(rest)
    const v4 = HOST_PORT_AUTH_RE.exec(rest)
    const hit = v6 || v4
    if (!hit) {
      throw new Error('未能识别代理主机和端口')
    }
    hostRaw = hit[1]
    portRaw = hit[2]
    if (hit[3] !== undefined) {
      username = safeDecode(hit[3])
      password = safeDecode(hit[4] ?? '')
    }
  }

  const host = normalizeHost(hostRaw)
  const port = normalizePort(portRaw)
  return {
    kind: protocol,
    host,
    port,
    username: username || null,
    password: password || null,
  }
}

function parseCurlCommand(line, { defaultProtocol = 'http', remark = '' } = {}) {
  const joined = line.replace(/\\\s*\n/g, ' ').trim()
  const tokens = tokenizeShellWords(joined)
  let proxyToken = ''
  let proxyUserToken = ''
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if ((t === '-x' || t === '--proxy') && tokens[i + 1]) {
      proxyToken = tokens[i + 1]
      i += 1
    } else if (t.startsWith('--proxy=')) {
      proxyToken = t.slice('--proxy='.length)
    } else if (t.startsWith('-x') && t.length > 2) {
      proxyToken = t.slice(2)
    } else if ((t === '-U' || t === '--proxy-user') && tokens[i + 1]) {
      proxyUserToken = tokens[i + 1]
      i += 1
    } else if (t.startsWith('--proxy-user=')) {
      proxyUserToken = t.slice('--proxy-user='.length)
    } else if (t.startsWith('-U') && t.length > 2) {
      proxyUserToken = t.slice(2)
    }
  }
  if (!proxyToken) {
    throw new Error('curl 命令中未找到 -x 或 --proxy 代理地址')
  }
  const parsed = parseEndpointToken(proxyToken, defaultProtocol)
  if (proxyUserToken) {
    const sep = proxyUserToken.indexOf(':')
    if (sep >= 0) {
      parsed.username = proxyUserToken.slice(0, sep) || null
      parsed.password = proxyUserToken.slice(sep + 1) || null
    } else {
      parsed.username = proxyUserToken
      parsed.password = ''
    }
  }
  parsed.name = inferLabelFromProxy(parsed, remark)
  return parsed
}

function isCurlLine(line) {
  return /^\s*curl(?:\s|$)/i.test(line)
}

function buildDedupKey(proxy) {
  const kind = String(proxy.kind || proxy.protocol || proxy.scheme || 'http').trim().toLowerCase()
  const normKind = kind === 'socks5h' || kind === 'socks' ? 'socks5' : kind
  const host = String(proxy.host || '').trim().replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  const port = Number(proxy.port) || 0
  const username = String(proxy.username || '').trim()
  return `${normKind}://${host}:${port}|${username}`
}

function buildEndpointKey(proxy) {
  const host = String(proxy.host || '').trim().replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
  const port = Number(proxy.port) || 0
  return `${host}:${port}`
}

function maskCredentialPair(pair) {
  const s = String(pair ?? '')
  if (!s) return ''
  const colon = s.indexOf(':')
  if (colon === -1) return '[REDACTED]'
  const user = s.slice(0, colon)
  return user ? `${user}:***` : '[REDACTED]'
}

function maskCredentialSegment(segment) {
  const s = String(segment ?? '')
  const schemeIdx = s.lastIndexOf('://')
  if (schemeIdx >= 0) {
    return `${s.slice(0, schemeIdx + 3)}${maskCredentialPair(s.slice(schemeIdx + 3))}`
  }
  return maskCredentialPair(s)
}

function maskQuerySecrets(str) {
  return String(str ?? '').replace(
    /([?&](?:api[_-]?key|token|access_token|refresh_token|secret|password|passwd|auth|key)=)([^&#\s]+)/gi,
    '$1[REDACTED]',
  )
}

function maskEndpointTokenPreview(rawToken) {
  let rest = String(rawToken ?? '').trim()
  while (
    rest.length >= 2 &&
    ((rest[0] === '"' && rest.at(-1) === '"') || (rest[0] === "'" && rest.at(-1) === "'"))
  ) {
    rest = rest.slice(1, -1).trim()
  }
  if (!rest) return ''
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(rest)
  if (!hasScheme) {
    const swapped = /^((?:\[[^\]]+\]|[^:\s/@]+):\d{1,5})@(.*)$/.exec(rest)
    if (swapped && swapped[2].includes(':')) {
      return `${swapped[1]}@${maskCredentialPair(swapped[2])}`
    }
  }
  const firstAt = rest.indexOf('@')
  const lastAt = rest.lastIndexOf('@')
  if (
    hasScheme &&
    firstAt >= 0 &&
    lastAt > firstAt &&
    /\s/.test(rest.slice(firstAt, lastAt)) &&
    /^(?:\[[^\]]+\]|[^:\s/@]+):\d{1,5}(?:[/?#]\S*)?(?=\s)/.test(rest.slice(firstAt + 1))
  ) {
    return rest.split(/\s+/).map((part) => maskEndpointTokenPreview(part)).join(' ')
  }
  if (lastAt >= 0) {
    const left = rest.slice(0, lastAt)
    const right = rest.slice(lastAt + 1)
    if (!hasScheme && !left.includes(':') && right.includes(':')) {
      return `${left}@${maskCredentialPair(right)}`
    }
    return `${maskCredentialSegment(left)}@${right}`
  }
  if (!hasScheme) {
    const v6 = /^(\[[^\]]+\]:\d{1,5}:[^:]+):(.*)$/.exec(rest)
    if (v6) return `${v6[1]}:***`
    const v4 = /^([^:\s/@]+:\d{1,5}:[^:]+):(.*)$/.exec(rest)
    if (v4) return `${v4[1]}:***`
    const fallback4 = /^([^:\s/@]+:[^:\s/@]+:[^:\s/@]+):(.*)$/.exec(rest)
    if (fallback4) return `${fallback4[1]}:***`
  }
  return rest
}

const PREVIEW_KV_SECRET_KEY_RE = /(?:password|passwd|pass|pwd|pw|secret|token|auth|key|密码|口令|密钥)/i
const PREVIEW_KV_KEY_SHAPE_RE = /^[A-Za-z_\u4e00-\u9fff -]{1,24}$/
const PREVIEW_PROTOCOL_KEY_RE = /^(?:https?|socks5h?|socks4a?|socks)$/i
const PREVIEW_HEADER_SECRET_RE = /(?:authorization|cookie|token|secret|key)/i
const PREVIEW_LEAKED_URI_RE = /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:(?!\*\*\*@)[^/\s@]+@/i
const PREVIEW_LEAKED_KV_RE = /(?:password|passwd|pass|pwd|pw|secret|token|authorization|api[_-]?key|rotate_url|client_secret|profile_key|cookie_key|private_key|密码|口令)\s*[:=：]\s*(?!\[REDACTED\])\S+/i
const PREVIEW_LEAKED_BEARER_RE = /Bearer\s+(?!\[REDACTED\])\S+/i

/**
 * Produce a safe preview string that masks credentials across valid and malformed proxy lines.
 */
export function buildMaskedProxyPreview(rawOrProxy) {
  if (rawOrProxy && typeof rawOrProxy === 'object') {
    const kind = String(rawOrProxy.kind || 'http').toLowerCase()
    const host = formatHostForUri(String(rawOrProxy.host || ''))
    const port = rawOrProxy.port || ''
    const userPart = rawOrProxy.username
      ? `${rawOrProxy.username}${rawOrProxy.password ? ':***' : ''}@`
      : ''
    return `${kind}://${userPart}${host}:${port}`
  }
  const text = cleanQuotes(rawOrProxy).replace(/\\\s*\n/g, ' ').trim().replace(/\s+/g, ' ')
  if (!text) return ''

  let masked = ''
  const kvMatch = /^([^:=：]{1,32}?)\s*([:=：])\s*(.+)$/.exec(text)
  if (isCurlLine(text)) {
    const tokens = tokenizeShellWords(text)
    const out = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]
      const combinedUserFlag = /^(-[a-zA-Z]*[Uu])(.+)$/.exec(tok)
      if ((tok === '-U' || tok === '--proxy-user' || tok === '-u' || tok === '--user') && i + 1 < tokens.length) {
        out.push(tok, maskCredentialPair(tokens[i + 1]))
        i += 1
      } else if (tok.startsWith('--proxy-user=')) {
        out.push(`--proxy-user=${maskCredentialPair(tok.slice('--proxy-user='.length))}`)
      } else if (tok.startsWith('--proxy-user:')) {
        out.push(`--proxy-user:${maskCredentialPair(tok.slice('--proxy-user:'.length))}`)
      } else if (tok.startsWith('--user=')) {
        out.push(`--user=${maskCredentialPair(tok.slice('--user='.length))}`)
      } else if (tok.startsWith('--user:')) {
        out.push(`--user:${maskCredentialPair(tok.slice('--user:'.length))}`)
      } else if (combinedUserFlag) {
        out.push(`${combinedUserFlag[1]}${maskCredentialPair(combinedUserFlag[2])}`)
      } else if ((tok === '-x' || tok === '--proxy') && i + 1 < tokens.length) {
        out.push(tok, maskEndpointTokenPreview(tokens[i + 1]))
        i += 1
      } else if (tok.startsWith('--proxy=')) {
        out.push(`--proxy=${maskEndpointTokenPreview(tok.slice('--proxy='.length))}`)
      } else if (tok.startsWith('-x') && tok.length > 2) {
        out.push(`-x${maskEndpointTokenPreview(tok.slice(2))}`)
      } else if ((tok === '-H' || tok === '--header') && i + 1 < tokens.length) {
        const hdr = tokens[i + 1]
        if (PREVIEW_HEADER_SECRET_RE.test(hdr)) {
          const colon = hdr.indexOf(':')
          out.push(tok, colon >= 0 ? `${hdr.slice(0, colon)}: [REDACTED]` : '[REDACTED]')
        } else {
          out.push(tok, hdr)
        }
        i += 1
      } else if (tok.startsWith('--header=')) {
        const hdr = tok.slice('--header='.length)
        if (PREVIEW_HEADER_SECRET_RE.test(hdr)) {
          const colon = hdr.indexOf(':')
          out.push(`--header=${colon >= 0 ? `${hdr.slice(0, colon)}: [REDACTED]` : '[REDACTED]'}`)
        } else {
          out.push(tok)
        }
      } else {
        out.push(maskQuerySecrets(tok.includes('://') || tok.includes('@') ? maskEndpointTokenPreview(tok) : tok))
      }
    }
    masked = out.join(' ')
  } else if (kvMatch) {
    const key = kvMatch[1].trim()
    const sep = kvMatch[2]
    const val = kvMatch[3]
    const hasSchemePrefix = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
    const validKeyShape = PREVIEW_KV_KEY_SHAPE_RE.test(key) && !hasSchemePrefix
    if (validKeyShape && PREVIEW_KV_SECRET_KEY_RE.test(key)) {
      masked = `${key}${sep}${sep === '：' ? '' : ' '}[REDACTED]`
    } else if (
      validKeyShape &&
      !PREVIEW_PROTOCOL_KEY_RE.test(key) &&
      (sep !== ':' || /^[^:=：]+\s*:\s+/.test(text))
    ) {
      masked = `${key}${sep}${sep === '：' ? '' : ' '}${maskQuerySecrets(maskEndpointTokenPreview(val))}`
    } else {
      masked = maskQuerySecrets(maskEndpointTokenPreview(text))
    }
  } else {
    masked = maskQuerySecrets(maskEndpointTokenPreview(text))
  }

  if (
    PREVIEW_LEAKED_URI_RE.test(masked) ||
    PREVIEW_LEAKED_KV_RE.test(masked) ||
    PREVIEW_LEAKED_BEARER_RE.test(masked)
  ) {
    return '[REDACTED]'
  }
  return masked.slice(0, 96)
}

/**
 * Strip plaintext password before returning parsed proxy metadata over HTTP or Agent tools.
 */
export function redactParsedProxy(proxy) {
  if (!proxy || typeof proxy !== 'object') return null
  return {
    name: proxy.name || `${proxy.host}:${proxy.port}`,
    kind: proxy.kind || 'http',
    host: proxy.host,
    port: proxy.port,
    username: proxy.username || null,
    hasPassword: Boolean(proxy.password),
    preview: buildMaskedProxyPreview(proxy),
  }
}

/**
 * Format a normalized proxy record into a canonical URI string for upstream bulk importers.
 */
export function formatProxyLineForImport(proxy) {
  const kind = normalizeProtocol(proxy.kind || proxy.protocol || proxy.scheme || 'http')
  const host = formatHostForUri(normalizeHost(proxy.host))
  const port = normalizePort(proxy.port)
  const auth = proxy.username
    ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password || '')}@`
    : ''
  return `${kind}://${auth}${host}:${port}`
}

/**
 * Parse a single proxy line (URI, compact host:port:user:pass, curl snippet, or IPv6).
 */
export function parseProxyLine(rawLine, { defaultProtocol = 'http', remark = '' } = {}) {
  const cleaned = cleanQuotes(rawLine).trim()
  if (!cleaned) {
    return { ok: false, error: '内容为空' }
  }
  try {
    if (isCurlLine(cleaned)) {
      return { ok: true, proxy: parseCurlCommand(cleaned, { defaultProtocol, remark }) }
    }
    const parsed = parseEndpointToken(cleaned, defaultProtocol)
    parsed.name = inferLabelFromProxy(parsed, remark)
    return { ok: true, proxy: parsed }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function tryParseKvBlock(lines, { defaultProtocol = 'http' } = {}) {
  const record = {}
  let matchedKeys = 0
  for (const raw of lines) {
    const trimmed = cleanQuotes(raw).trim()
    if (!trimmed) continue
    const m = KV_LINE_RE.exec(trimmed)
    if (!m) return null
    const rawKey = m[1].trim().toLowerCase()
    const mapped = KV_KEY_MAP[rawKey]
    if (!mapped) return null
    record[mapped] = m[2].trim()
    matchedKeys += 1
  }
  if (matchedKeys < 2 || !record.host || !record.port) return null
  try {
    const proxy = {
      kind: normalizeProtocol(record.protocol, defaultProtocol),
      host: normalizeHost(record.host),
      port: normalizePort(record.port),
      username: record.username || null,
      password: record.password || null,
    }
    proxy.name = inferLabelFromProxy(proxy, record.name || '')
    return { ok: true, proxy }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function isLikelyRemarkHeader(line) {
  const s = line.trim()
  if (!s || s.length > 40) return false
  if (/[:/@]/.test(s)) return false
  if (isCurlLine(s)) return false
  return true
}

/**
 * Parse a multi-line batch of proxy definitions with intra-batch and existing-pool deduplication.
 * Returned `items` carry normalized proxy objects; callers MUST redact via `redactParsedProxy`
 * before emitting over HTTP or Agent tools.
 */
export function parseProxyBatch(rawText, { existingProxies = [], defaultProtocol = 'http', maxLines = 500 } = {}) {
  const normalizedText = cleanQuotes(rawText).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const joinedContinuations = normalizedText.replace(/\\\s*\n/g, ' ')
  const rawLines = joinedContinuations.split('\n')

  const existingKeys = new Set()
  const existingEndpoints = new Set()
  for (const px of Array.isArray(existingProxies) ? existingProxies : []) {
    if (!px || !px.host || !px.port) continue
    existingKeys.add(buildDedupKey(px))
    existingEndpoints.add(buildEndpointKey(px))
  }

  const seenBatchKeys = new Set()
  const items = []
  const errors = []
  const duplicates = []
  let duplicateInBatch = 0
  let duplicateExisting = 0
  let parsedTotal = 0

  const recordCandidate = (lineNumber, candidate, rawForMask) => {
    parsedTotal += 1
    if (!candidate.ok) {
      errors.push({
        lineNumber,
        rawPreview: buildMaskedProxyPreview(rawForMask),
        error: candidate.error,
      })
      return
    }
    const proxy = candidate.proxy
    const key = buildDedupKey(proxy)
    const preview = buildMaskedProxyPreview(proxy)
    if (seenBatchKeys.has(key)) {
      duplicateInBatch += 1
      duplicates.push({ lineNumber, reason: 'batch_duplicate', key, preview })
      return
    }
    if (existingKeys.has(key)) {
      duplicateExisting += 1
      duplicates.push({ lineNumber, reason: 'existing_duplicate', key, preview })
      return
    }
    seenBatchKeys.add(key)
    const sameEndpointWarning = existingEndpoints.has(buildEndpointKey(proxy))
    items.push({ ...proxy, lineNumber, key, sameEndpointWarning })
  }

  // Group non-empty paragraphs to support key/value blocks cleanly
  const blocks = []
  let curBlock = []
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i].trim()
    if (!line) {
      if (curBlock.length > 0) {
        blocks.push(curBlock)
        curBlock = []
      }
      continue
    }
    curBlock.push({ lineNumber: i + 1, text: line })
  }
  if (curBlock.length > 0) blocks.push(curBlock)

  const cap = Math.max(1, Math.min(2000, Math.trunc(maxLines) || 500))
  let consumedEntries = 0

  for (const block of blocks) {
    if (consumedEntries >= cap) break
    const kvRes = tryParseKvBlock(block.map((b) => b.text), { defaultProtocol })
    if (kvRes) {
      consumedEntries += 1
      recordCandidate(block[0].lineNumber, kvRes, `${block[0].text}`)
      continue
    }
    let pendingRemark = ''
    for (let j = 0; j < block.length; j += 1) {
      if (consumedEntries >= cap) break
      const entry = block[j]
      const nextEntry = block[j + 1]
      if (!pendingRemark && nextEntry && isCurlLine(nextEntry.text) && isLikelyRemarkHeader(entry.text)) {
        pendingRemark = entry.text
        continue
      }
      if (entry.text.startsWith('#')) continue
      consumedEntries += 1
      const res = parseProxyLine(entry.text, { defaultProtocol, remark: pendingRemark })
      recordCandidate(entry.lineNumber, res, entry.text)
      pendingRemark = ''
    }
  }

  return {
    items,
    errors,
    duplicates,
    summary: {
      total: parsedTotal,
      valid: items.length,
      invalid: errors.length,
      duplicateInBatch,
      duplicateExisting,
    },
  }
}
