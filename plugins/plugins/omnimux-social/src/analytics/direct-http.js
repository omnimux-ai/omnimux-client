import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { createBrotliDecompress, createUnzip } from 'node:zlib'
import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SocialError } from '../errors.js'
import { ANTI_BOT_CHALLENGE_SELECTOR, detectHumanAuthChallenge } from '../publish/adapters/common.js'
import { redactLogLine, sanitizeSafeHttpUrl } from '../redact.js'
import { cleanHandleSegment, parseHumanCount } from './collectors/common.js'
import { parseYouTubePayloads } from './collectors/youtube.js'

const MAX_HTML_BYTES = 6 * 1024 * 1024
const DEFAULT_FETCH_TIMEOUT_MS = 15_000
const DNS_TIMEOUT_MS = 5_000
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const YOUTUBE_HOSTS = Object.freeze(['youtube.com', 'youtu.be'])
const YOUTUBE_AUTH_GATE_HOSTS = Object.freeze(['accounts.google.com', 'consent.google.com'])
const PRIVATE_HOSTNAMES = new Set(['localhost', 'localhost.localdomain', 'instance-data', 'metadata', 'metadata.google.internal', 'metadata.goog'])
const PRIVATE_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.home.arpa']
const SENSITIVE_REDIRECT_HEADERS = new Set(['cookie', 'cookie2', 'authorization', 'proxy-authorization', 'x-api-key'])

const DEFAULT_HEADERS = Object.freeze({
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
})

function hostMatchesDomain(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function isPrivateIpv4(host) {
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false
  const octets = parts.map(Number)
  if (octets.some((v) => v > 255)) return false
  const [a, b, c] = octets
  if (a === 0 || a === 127) return true
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  return a >= 224
}

function isSyntheticProxyIpv4(address) {
  if (typeof address !== 'string' || isIP(address) !== 4) return false
  const parts = address.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p))) return false
  const octets = parts.map(Number)
  return octets.every((v) => v >= 0 && v <= 255) && octets[0] === 198 && (octets[1] === 18 || octets[1] === 19)
}

function isAlternativeNumericIpv4(host) {
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true
  const parts = host.split('.')
  if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|[1-9]\d*)$/i.test(p))) {
    const canonical = parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && !/^0\d/.test(p))
    return !canonical
  }
  return false
}

function expandIpv6Words(raw) {
  const withoutZone = raw.includes('%') ? raw.slice(0, raw.indexOf('%')) : raw
  let text = withoutZone.trim().toLowerCase()
  if (!text || !text.includes(':')) return null
  const lastColon = text.lastIndexOf(':')
  const tail = lastColon >= 0 ? text.slice(lastColon + 1) : ''
  if (tail.includes('.')) {
    const octets = tail.split('.').map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN))
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    const hi = ((octets[0] << 8) | octets[1]).toString(16)
    const lo = ((octets[2] << 8) | octets[3]).toString(16)
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parseSide = (side) => {
    if (!side) return []
    const out = []
    for (const token of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null
      out.push(Number.parseInt(token, 16))
    }
    return out
  }
  if (halves.length === 1) {
    const words = parseSide(halves[0])
    return words && words.length === 8 ? words : null
  }
  const left = parseSide(halves[0])
  const right = parseSide(halves[1])
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array(missing).fill(0), ...right]
}

function isPrivateIpv6(value) {
  const words = expandIpv6Words(value)
  if (!words) return true
  const [w0, w1, , , , w5, w6, w7] = words
  const zeroPrefix = w0 === 0 && w1 === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0
  if (zeroPrefix && w5 === 0xffff) {
    const embedded = `${(w6 >> 8) & 0xff}.${w6 & 0xff}.${(w7 >> 8) & 0xff}.${w7 & 0xff}`
    return isPrivateIpv4(embedded)
  }
  if ((w0 & 0xe000) !== 0x2000) return true
  if (w0 === 0x2001 && w1 < 0x0200) return true
  if (w0 === 0x2001 && w1 === 0x0db8) return true
  if (w0 === 0x2002) return true
  if (w0 === 0x3fff && w1 < 0x1000) return true
  return false
}

function isPrivateAddress(address) {
  const clean = typeof address === 'string' ? address.trim().toLowerCase().replace(/^\[|\]$/g, '') : ''
  if (!clean) return true
  return clean.includes(':') ? isPrivateIpv6(clean) : isPrivateIpv4(clean)
}

function isDisallowedHostnameLiteral(hostname) {
  const raw = typeof hostname === 'string' ? hostname.trim().toLowerCase() : ''
  if (!raw || raw.includes('..')) return true
  const clean = raw.replace(/\.+$/, '')
  if (!clean) return true
  if (clean.startsWith('[') || clean.includes(':') || isIP(clean) !== 0) return true
  if (PRIVATE_HOSTNAMES.has(clean)) return true
  if (PRIVATE_HOST_SUFFIXES.some((s) => clean.endsWith(s))) return true
  if (isAlternativeNumericIpv4(clean)) return true
  return isPrivateIpv4(clean)
}

function stripCrossOriginHeaders(headers) {
  if (!headers || typeof headers !== 'object') return {}
  const kept = {}
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_REDIRECT_HEADERS.has(k.toLowerCase())) {
      kept[k] = v
    }
  }
  return kept
}

async function resolvePublicAddresses(cleanHost, { resolver, allowSyntheticProxy, timeoutMs }) {
  let answers
  try {
    let timer = null
    answers = await Promise.race([
      resolver(cleanHost, { all: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEOUT' })), Math.min(timeoutMs, DNS_TIMEOUT_MS))
        timer.unref?.()
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer)
    })
  } catch (err) {
    const code = err?.code ? String(err.code) : 'ENOTFOUND'
    return { ok: false, reasonCode: 'direct_http_network_error', message: `YouTube DNS 解析失败（${code}）` }
  }
  const list = Array.isArray(answers) ? answers : []
  if (list.length === 0) {
    return { ok: false, reasonCode: 'direct_http_network_error', message: 'YouTube DNS 解析结果为空' }
  }
  const pinned = []
  for (const ans of list) {
    const rawAddr = typeof ans === 'string' ? ans : ans?.address
    const rawFamily = typeof ans === 'object' && ans !== null && 'family' in ans ? ans.family : undefined
    const clean = typeof rawAddr === 'string' ? rawAddr.trim().replace(/^\[|\]$/g, '').split('%')[0] : ''
    const family = isIP(clean)
    if (!clean || (family !== 4 && family !== 6) || (rawFamily !== undefined && rawFamily !== family)) {
      return { ok: false, reasonCode: 'invalid-input', message: `拒绝非法解析地址：${cleanHost}` }
    }
    const synthAllowed = allowSyntheticProxy && family === 4 && isSyntheticProxyIpv4(clean)
    if (isPrivateAddress(clean) && !synthAllowed) {
      return { ok: false, reasonCode: 'invalid-input', message: `拒绝访问内网或保留解析地址：${cleanHost}` }
    }
    pinned.push({ address: clean, family })
  }
  return { ok: true, addresses: pinned }
}

async function assertAllowedYouTubeHop(rawUrl, { resolver, requireDns = false, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {}) {
  const safe = sanitizeSafeHttpUrl(rawUrl)
  if (!safe) {
    return { ok: false, status: 'failed', reasonCode: 'invalid-input', message: 'Valid YouTube URL is required for direct HTTP collection' }
  }
  let parsed
  try {
    parsed = new URL(safe)
  } catch {
    return { ok: false, status: 'failed', reasonCode: 'invalid-input', message: 'Valid YouTube URL is required' }
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, status: 'failed', reasonCode: 'insecure-endpoint', message: 'YouTube direct collection requires HTTPS URLs' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 'failed', reasonCode: 'invalid-input', message: 'URL must not contain credentials' }
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, status: 'failed', reasonCode: 'invalid-input', message: `Refusing non-443 port "${parsed.port}" on direct collection` }
  }
  const cleanHost = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  if (isDisallowedHostnameLiteral(cleanHost)) {
    return { ok: false, status: 'failed', reasonCode: 'invalid-input', message: `Refusing disallowed host "${cleanHost}"` }
  }
  if (YOUTUBE_AUTH_GATE_HOSTS.some((domain) => hostMatchesDomain(cleanHost, domain)) || cleanHost === 'consent.youtube.com') {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'needs_human_auth',
      message: 'YouTube 页面跳转至登录或隐私确认页，需人工授权后重试。',
    }
  }
  const inAllowlist = YOUTUBE_HOSTS.some((domain) => hostMatchesDomain(cleanHost, domain))
  if (!inAllowlist) {
    return { ok: false, status: 'failed', reasonCode: 'invalid-input', message: `URL host "${cleanHost}" is outside YouTube allowlist` }
  }
  if (parsed.pathname.startsWith('/signin')) {
    return {
      ok: false,
      status: 'needs_human_auth',
      reasonCode: 'needs_human_auth',
      message: 'YouTube 页面需要先通过登录确认，请完成账号授权后重试。',
    }
  }

  let addresses = null
  if (requireDns) {
    const dnsRes = await resolvePublicAddresses(cleanHost, {
      resolver: resolver || dnsLookup,
      allowSyntheticProxy: true,
      timeoutMs,
    })
    if (!dnsRes.ok) {
      return { ok: false, status: 'failed', reasonCode: dnsRes.reasonCode, message: dnsRes.message }
    }
    addresses = dnsRes.addresses
  }

  return { ok: true, safeUrl: parsed.toString(), addresses }
}

function pinnedYouTubeRequest(targetUrl, init, pinnedAddresses, requestImpl = httpsRequest) {
  if (!Array.isArray(pinnedAddresses) || pinnedAddresses.length === 0) {
    return Promise.reject(new SocialError('invalid-input', 'Missing pinned DNS addresses for direct request'))
  }
  const signal = init?.signal
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
  }
  const parsed = new URL(targetUrl)
  const cleanHost = parsed.hostname.replace(/^\[|\]$/g, '')
  return new Promise((resolve, reject) => {
    let settled = false
    let activeRes = null
    let activeBody = null
    let req = null
    let destroyOnAssign = false
    const pinnedLookup = (_hostname, opts, cb) => {
      const callback = typeof opts === 'function' ? opts : cb
      if (typeof callback !== 'function') return
      if (typeof opts === 'object' && opts !== null && opts.all === true) {
        callback(null, pinnedAddresses.map((e) => ({ address: e.address, family: e.family })))
        return
      }
      const family = typeof opts === 'object' && opts !== null ? opts.family : undefined
      const picked = family === 4 || family === 6
        ? pinnedAddresses.find((e) => e.family === family)
        : pinnedAddresses[0]
      if (!picked) {
        callback(Object.assign(new Error('Pinned address family mismatch'), { code: 'ENOTFOUND' }))
        return
      }
      callback(null, picked.address, picked.family)
    }

    const reqHeaders = {}
    if (init?.headers && typeof init.headers === 'object') {
      for (const [k, v] of Object.entries(init.headers)) {
        if (k.toLowerCase() !== 'accept-encoding') reqHeaders[k] = v
      }
    }
    reqHeaders['accept-encoding'] = 'identity'

    const onAbort = () => {
      const err = signal?.reason instanceof Error ? signal.reason : new Error('Aborted')
      activeBody?.destroy?.(err)
      activeRes?.destroy?.(err)
      req?.destroy?.(err)
      if (!settled) {
        settled = true
        reject(err)
      }
    }
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort)
    }

    req = requestImpl(parsed, {
      method: 'GET',
      headers: reqHeaders,
      signal,
      agent: false,
      lookup: pinnedLookup,
      ...(isIP(cleanHost) === 0 ? { servername: cleanHost } : {}),
    }, (incoming) => {
      if (settled) {
        incoming.on('error', () => {})
        incoming.resume()
        return
      }
      settled = true
      activeRes = incoming
      try {
        const status = incoming.statusCode ?? 500
        if (!Number.isInteger(status) || status < 200 || status > 599) {
          throw new Error(`Invalid HTTP response status: ${String(incoming.statusCode)}`)
        }
        const resHeaders = new Headers()
        for (const [key, value] of Object.entries(incoming.headers)) {
          if (value !== undefined) resHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value))
        }
        if ([204, 205, 304].includes(status) || REDIRECT_STATUSES.has(status)) {
          cleanup()
          incoming.on?.('error', () => {})
          if (typeof incoming.destroy === 'function') incoming.destroy()
          else incoming.resume?.()
          if (req) req.destroy?.()
          else destroyOnAssign = true
          resolve(new Response(null, { status, headers: resHeaders }))
          return
        }
        let bodyStream = incoming
        const encoding = resHeaders.get('content-encoding')?.toLowerCase()
        if (encoding === 'gzip' || encoding === 'deflate' || encoding === 'br') {
          const opts = { maxOutputLength: MAX_HTML_BYTES + 1024 }
          const decoder = encoding === 'br' ? createBrotliDecompress(opts) : createUnzip(opts)
          incoming.on('error', (err) => decoder.destroy(err))
          decoder.once('error', () => {
            if (!req?.destroyed) req?.destroy?.()
            cleanup()
          })
          bodyStream = incoming.pipe(decoder)
          resHeaders.delete('content-length')
          resHeaders.delete('content-encoding')
        }
        activeBody = bodyStream
        bodyStream.once?.('end', cleanup)
        bodyStream.once?.('close', cleanup)
        bodyStream.once?.('error', cleanup)
        resolve(new Response(Readable.toWeb(bodyStream), { status, headers: resHeaders }))
      } catch (err) {
        cleanup()
        incoming.on?.('error', () => {})
        incoming.destroy?.()
        if (req) req.destroy?.()
        else destroyOnAssign = true
        reject(err)
      }
    })

    if (destroyOnAssign) req.destroy?.()
    else if (signal) signal.addEventListener('abort', onAbort, { once: true })

    req.on('error', (err) => {
      cleanup()
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    req.end()
  })
}

/**
 * Extract a balanced JSON object starting immediately after `marker` inside HTML/script text.
 */
export function extractBalancedJsonObject(text, marker) {
  if (typeof text !== 'string' || !marker) return null
  const idx = text.indexOf(marker)
  if (idx < 0) return null
  const openPos = text.indexOf('{', idx + marker.length)
  if (openPos < 0 || openPos - (idx + marker.length) > 48) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = openPos; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(openPos, i + 1))
        } catch {
          return null
        }
      }
    }
  }
  return null
}

function decodeHtmlEntities(raw) {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function readMetaContent(html, key) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const reA = new RegExp(`<meta[^>]+(?:property|name)=["']${escapedKey}["'][^>]+content=["']([^"']*)["']`, 'i')
  const reB = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escapedKey}["']`, 'i')
  const match = reA.exec(html) || reB.exec(html)
  return match ? decodeHtmlEntities(match[1]).trim() : ''
}

function readTitleTag(html) {
  const m = /<title[^>]*>([^<]*)<\/title>/i.exec(html)
  return m ? decodeHtmlEntities(m[1]).trim() : ''
}

function hasWafMarkup(html) {
  if (!html) return false
  const markerRe = /(?:class|id)=["'][^"']*(?:_wafchallengeid|waforiginalreid|cf-challenge-running|cf-turnstile)[^"']*["']|challenges\.cloudflare\.com|arkoselabs/i
  void ANTI_BOT_CHALLENGE_SELECTOR
  return markerRe.test(html)
}

function stripMarkupForAuthDetection(html) {
  return String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function readResponseTextBounded(response, maxBytes) {
  const reader = response?.body && typeof response.body.getReader === 'function'
    ? response.body.getReader()
    : null
  if (!reader) {
    const html = await response.text()
    if (Buffer.byteLength(html, 'utf8') > maxBytes) {
      return { tooLarge: true, html: '' }
    }
    return { tooLarge: false, html }
  }
  const chunks = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      totalBytes += value.byteLength || value.length || 0
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        return { tooLarge: true, html: '' }
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock?.()
  }
  return { tooLarge: false, html: Buffer.concat(chunks).toString('utf8') }
}

function normalizeYouTubeChannelUrl(rawUrl) {
  const safe = sanitizeSafeHttpUrl(rawUrl)
  if (!safe) return ''
  try {
    const parsed = new URL(safe)
    const path = parsed.pathname.replace(/\/+$/, '') || '/'
    if (/^\/(?:@[^/]+|channel\/UC[\w-]{22}|c\/[^/]+|user\/[^/]+)$/i.test(path)) {
      parsed.pathname = `${path}/videos`
    }
    return parsed.toString()
  } catch {
    return safe
  }
}

function extractYouTubeVideoId(url) {
  try {
    const u = new URL(url)
    const v = u.searchParams.get('v')
    if (v && /^[A-Za-z0-9_-]{6,32}$/.test(v)) return v
    const m = u.pathname.match(/\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,32})/)
    if (m) return m[1]
    if (u.hostname.toLowerCase().includes('youtu.be')) {
      const seg = u.pathname.split('/').filter(Boolean)[0]
      if (seg && /^[A-Za-z0-9_-]{6,32}$/.test(seg)) return seg
    }
  } catch {
    return ''
  }
  return ''
}

async function fetchPublicHtml(fetchImpl, targetUrl, timeoutMs, { resolver = null, requestImpl = undefined } = {}) {
  const useCustomFetch = typeof fetchImpl === 'function' && fetchImpl !== globalThis.fetch
  const requireDns = !useCustomFetch || typeof resolver === 'function'
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let currentUrl = targetUrl
  let activeHeaders = { ...DEFAULT_HEADERS }
  let initialOrigin = ''
  try {
    initialOrigin = new URL(targetUrl).origin
  } catch {
    initialOrigin = ''
  }

  let response = null
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const hopCheck = await assertAllowedYouTubeHop(currentUrl, { resolver, requireDns, timeoutMs })
      if (!hopCheck.ok) {
        return {
          ok: false,
          status: hopCheck.status || 'failed',
          reasonCode: hopCheck.reasonCode,
          message: hopCheck.message,
        }
      }
      currentUrl = hopCheck.safeUrl
      const init = {
        method: 'GET',
        redirect: 'manual',
        headers: activeHeaders,
        signal: controller.signal,
      }
      response = useCustomFetch
        ? await fetchImpl(currentUrl, init)
        : await pinnedYouTubeRequest(currentUrl, init, hopCheck.addresses, requestImpl)

      if (REDIRECT_STATUSES.has(Number(response.status))) {
        await response.body?.cancel?.().catch(() => {})
        const rawLoc = response.headers?.get?.('location')
        const loc = typeof rawLoc === 'string' ? rawLoc.trim() : ''
        if (!loc) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'direct_http_error',
            message: `YouTube 返回无效重定向（HTTP ${response.status}）`,
          }
        }
        if (hop >= MAX_REDIRECTS) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'direct_http_error',
            message: `YouTube 重定向超过 ${MAX_REDIRECTS} 次限制`,
          }
        }
        let nextUrl = ''
        try {
          nextUrl = new URL(loc, currentUrl).toString()
          if (new URL(nextUrl).origin !== initialOrigin) {
            activeHeaders = stripCrossOriginHeaders(activeHeaders)
          }
        } catch {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'invalid-input',
            message: 'YouTube 重定向目标地址无效',
          }
        }
        currentUrl = nextUrl
        continue
      }

      break
    }

    if (!response) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: 'direct_http_error',
        message: 'YouTube HTTP 未返回有效响应',
      }
    }

    const finalUrl = response.url || currentUrl
    const finalCheck = await assertAllowedYouTubeHop(finalUrl, { resolver, requireDns: false, timeoutMs })
    if (!finalCheck.ok) {
      await response.body?.cancel?.().catch(() => {})
      return {
        ok: false,
        status: finalCheck.status || 'failed',
        reasonCode: finalCheck.reasonCode,
        message: finalCheck.message,
      }
    }

    if (response.status === 401 || response.status === 403 || response.status === 429) {
      await response.body?.cancel?.().catch(() => {})
      return {
        ok: false,
        status: 'needs_human_auth',
        reasonCode: 'needs_human_auth',
        message: `YouTube 返回访问限制（HTTP ${response.status}），请在浏览器环境中登录或稍后重试。`,
      }
    }
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {})
      return {
        ok: false,
        status: 'failed',
        reasonCode: 'direct_http_error',
        message: `YouTube HTTP 请求失败（HTTP ${response.status}）`,
      }
    }

    const contentLength = Number(response.headers?.get?.('content-length') || 0)
    if (Number.isFinite(contentLength) && contentLength > MAX_HTML_BYTES) {
      await response.body?.cancel?.().catch(() => {})
      return {
        ok: false,
        status: 'failed',
        reasonCode: 'payload-too-large',
        message: 'YouTube 页面体积超出直接解析限制',
      }
    }

    const readOutcome = await readResponseTextBounded(response, MAX_HTML_BYTES)
    if (readOutcome.tooLarge) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: 'payload-too-large',
        message: 'YouTube 页面体积超出直接解析限制',
      }
    }
    const html = readOutcome.html

    const title = readTitleTag(html)
    const challenge = detectHumanAuthChallenge({
      url: finalUrl,
      title,
      text: stripMarkupForAuthDetection(html.slice(0, 16_000)).slice(0, 4_000),
      wafMarker: hasWafMarkup(html) ? 'anti_bot_waf_challenge' : '',
    })
    if (challenge.detected) {
      return {
        ok: false,
        status: 'needs_human_auth',
        reasonCode: 'needs_human_auth',
        message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
      }
    }

    return { ok: true, url: finalUrl, title, html }
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      reasonCode: err instanceof SocialError ? err.code : 'direct_http_network_error',
      message: redactLogLine(err instanceof Error ? err.message : String(err)),
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Built-in pure-HTTP public adapter for YouTube channels & videos (0 browser launches).
 */
export function createYouTubeDirectAdapter({
  fetchImpl = globalThis.fetch,
  resolver = null,
  requestImpl = undefined,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  logger = undefined,
} = {}) {
  return {
    platform: 'youtube',

    async collectProfile({ target, safeProfileUrl, limit = 20 } = {}) {
      if (typeof fetchImpl !== 'function' && !requestImpl) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          message: 'HTTP fetch runtime unavailable',
        }
      }

      const rawUrl = safeProfileUrl || target?.profileUrl || ''
      const extId = cleanHandleSegment(target?.externalId)
      const handle = cleanHandleSegment(target?.handle || extId)
      const targetUrl = normalizeYouTubeChannelUrl(rawUrl)
        || (/^UC[\w-]{22}$/.test(extId)
          ? `https://www.youtube.com/channel/${extId}/videos`
          : (handle ? `https://www.youtube.com/@${encodeURIComponent(handle)}/videos` : ''))
      if (!targetUrl) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'invalid-input',
          message: 'Unable to resolve YouTube channel URL',
        }
      }

      const page = await fetchPublicHtml(fetchImpl, targetUrl, timeoutMs, { resolver, requestImpl })
      if (!page.ok) return page

      const initialData = extractBalancedJsonObject(page.html, 'var ytInitialData =')
        || extractBalancedJsonObject(page.html, 'ytInitialData =')
      const parsed = initialData ? parseYouTubePayloads([], initialData, { target }) : { items: [], profileStats: null, profileInfo: null }
      const ogTitle = readMetaContent(page.html, 'og:title')
      const ogDesc = readMetaContent(page.html, 'og:description')
      const ogImg = sanitizeSafeHttpUrl(readMetaContent(page.html, 'og:image'))
      const canonical = sanitizeSafeHttpUrl(readMetaContent(page.html, 'og:url')) || targetUrl
      const canonicalMatch = canonical.match(/\/channel\/(UC[\w-]{22})/i)

      const profileInfo = {
        nickname: parsed.profileInfo?.nickname || ogTitle || null,
        handle: parsed.profileInfo?.handle || (handle ? `@${handle}` : null),
        avatarUrl: parsed.profileInfo?.avatarUrl || ogImg || null,
        bio: parsed.profileInfo?.bio || ogDesc || null,
        canonicalId: parsed.profileInfo?.canonicalId || canonicalMatch?.[1] || (/^UC[\w-]{22}$/.test(extId) ? extId : null),
        profileUrl: parsed.profileInfo?.profileUrl || canonical,
      }
      const profileStats = parsed.profileStats || {
        followerCount: null,
        followingCount: null,
        totalLikes: null,
        worksCount: null,
      }
      const items = (Array.isArray(parsed.items) ? parsed.items : []).slice(0, limit)
      const hasProfile = Boolean(profileInfo.nickname || profileInfo.avatarUrl || profileInfo.canonicalId)
      const hasStats = profileStats.followerCount != null || profileStats.worksCount != null
      if (!hasProfile && !hasStats && items.length === 0) {
        logger?.debug?.('omnimux-social: youtube direct HTTP returned no structured payload', { targetUrl })
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_analytics_payload',
          message: 'YouTube 直连未解析出频道资料或作品数据',
        }
      }

      return {
        ok: true,
        status: 'ok',
        source: 'direct_http',
        reasonCode: null,
        profileStats,
        profileInfo,
        items,
        message: `Collected ${items.length} works from youtube via direct HTTP.`,
      }
    },

    async collectPost({ url } = {}) {
      if (typeof fetchImpl !== 'function' && !requestImpl) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          message: 'HTTP fetch runtime unavailable',
        }
      }

      const page = await fetchPublicHtml(fetchImpl, url, timeoutMs, { resolver, requestImpl })
      if (!page.ok) return page

      const player = extractBalancedJsonObject(page.html, 'var ytInitialPlayerResponse =')
        || extractBalancedJsonObject(page.html, 'ytInitialPlayerResponse =')
      const initialData = extractBalancedJsonObject(page.html, 'var ytInitialData =')
        || extractBalancedJsonObject(page.html, 'ytInitialData =')
      const playabilityStatus = String(player?.playabilityStatus?.status || '').toUpperCase()
      if (playabilityStatus === 'LOGIN_REQUIRED' || playabilityStatus === 'UNPLAYABLE') {
        const reasonText = String(player?.playabilityStatus?.reason || '').trim()
        if (/sign in|login|confirm your age|bot/i.test(reasonText) || playabilityStatus === 'LOGIN_REQUIRED') {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            message: '该视频需要登录或人机验证后采集，请在「社媒运营」中登录对应账号后重试。',
          }
        }
      }

      const details = player?.videoDetails || null
      const parsed = initialData ? parseYouTubePayloads([], initialData) : { items: [], profileInfo: null }
      const wantedId = extractYouTubeVideoId(url) || String(details?.videoId || '').trim()
      const matchedItem = wantedId
        ? ((parsed.items || []).find((item) => String(item.itemId) === wantedId) || null)
        : ((parsed.items || [])[0] || null)
      const detailsMatch = Boolean(details && (!wantedId || !details.videoId || String(details.videoId) === wantedId))

      const title = (detailsMatch ? details.title : null)
        || matchedItem?.title
        || readMetaContent(page.html, 'og:title')
        || page.title
        || ''
      const text = (detailsMatch ? details.shortDescription : null)
        || matchedItem?.text
        || readMetaContent(page.html, 'og:description')
        || title
        || ''
      const thumbs = details?.thumbnail?.thumbnails
      const detailThumb = detailsMatch && Array.isArray(thumbs) && thumbs.length > 0
        ? sanitizeSafeHttpUrl(thumbs[thumbs.length - 1]?.url)
        : null
      const coverUrl = detailThumb
        || sanitizeSafeHttpUrl(matchedItem?.coverUrl)
        || sanitizeSafeHttpUrl(readMetaContent(page.html, 'og:image'))
        || (wantedId ? `https://i.ytimg.com/vi/${wantedId}/hqdefault.jpg` : '')
      const videoUrl = sanitizeSafeHttpUrl(matchedItem?.videoUrl) || null
      const duration = (detailsMatch && details?.lengthSeconds ? parseHumanCount(details.lengthSeconds) : null)
        ?? matchedItem?.duration
        ?? null
      const viewCount = (detailsMatch && details?.viewCount ? parseHumanCount(details.viewCount) : null)
        ?? matchedItem?.viewCount
        ?? null

      if (!title && !text && !coverUrl && !(detailsMatch && details?.videoId)) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_analytics_payload',
          message: '未能从 youtube 帖子页面直接解析出有效内容。',
        }
      }

      const authorName = (detailsMatch ? details?.author : null) || parsed.profileInfo?.nickname || readMetaContent(page.html, 'author') || ''
      const microformat = detailsMatch ? (player?.microformat?.playerMicroformatRenderer || null) : null
      const postedAtRaw = microformat?.publishDate || microformat?.uploadDate || null
      const postedAtMs = postedAtRaw ? Date.parse(postedAtRaw) : NaN

      return {
        ok: true,
        status: 'ok',
        source: 'direct_http',
        data: {
          title: String(title || '').trim(),
          text: String(text || '').trim(),
          cover_url: coverUrl,
          video_url: videoUrl,
          images: [],
          duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
          posted_at: Number.isFinite(postedAtMs) ? new Date(postedAtMs).toISOString() : null,
          type: 'video',
          author: {
            name: String(authorName || '').trim(),
            handle: parsed.profileInfo?.handle || cleanHandleSegment(authorName) || '',
            avatar: sanitizeSafeHttpUrl(parsed.profileInfo?.avatarUrl) || '',
          },
          stats: {
            views: viewCount ?? null,
            likes: matchedItem?.likeCount ?? null,
            comments: matchedItem?.commentCount ?? null,
            shares: matchedItem?.shareCount ?? null,
            saves: matchedItem?.collectCount ?? null,
          },
        },
      }
    },
  }
}

/**
 * Registry holding direct HTTP (browserless) platform adapters.
 * Ships with clean-room public YouTube support and allows compliant runtime
 * registration for additional private/external adapters without embedding
 * reverse-engineered signatures in the public repository.
 */
export function createDirectTransportRegistry({
  fetchImpl = globalThis.fetch,
  resolver = null,
  requestImpl = undefined,
  logger = undefined,
} = {}) {
  const adapters = new Map()
  adapters.set('youtube', createYouTubeDirectAdapter({ fetchImpl, resolver, requestImpl, logger }))

  return {
    register(platform, adapter) {
      const canonical = normalizePlatformId(platform)
      if (!canonical) {
        throw new SocialError('invalid-input', `Cannot register direct adapter for unknown platform "${platform}"`)
      }
      if (!adapter || (typeof adapter.collectProfile !== 'function' && typeof adapter.collectPost !== 'function')) {
        throw new SocialError('invalid-input', 'Direct transport adapter must implement collectProfile or collectPost')
      }
      adapters.set(canonical, adapter)
    },

    get(platform) {
      const canonical = normalizePlatformId(platform)
      return adapters.get(canonical) || null
    },

    has(platform, operation = 'target_profile') {
      const canonical = normalizePlatformId(platform)
      const adapter = adapters.get(canonical)
      if (!adapter) return false
      const op = String(operation || '').toLowerCase()
      if (op === 'target_post' || op === 'post' || op === 'collect_post') {
        return typeof adapter.collectPost === 'function'
      }
      return typeof adapter.collectProfile === 'function'
    },

    listPlatforms() {
      return [...adapters.keys()]
    },
  }
}
