import { lookup } from 'node:dns/promises'
import { createReadStream, existsSync, readdirSync, statSync, unlinkSync, writeFileSync, copyFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { basename, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { open as openFile } from 'node:fs/promises'
import { InfluencerError } from './errors.js'
import { resolveContainedPath } from './paths.js'

const MAX_REMOTE_BYTES = 100 * 1024 * 1024 // 100 MiB cap for reference videos/images
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const CACHE_MAX_ENTRIES = 100
const CACHE_MAX_TOTAL_BYTES = 256 * 1024 * 1024

const MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
})

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true // multicast / reserved
  return false
}

function parseIpv6Hextets(raw) {
  let s = String(raw || '').trim().toLowerCase()
  if (!s) return null
  const zoneIdx = s.indexOf('%')
  if (zoneIdx >= 0) s = s.slice(0, zoneIdx)
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  if (!net.isIPv6(s)) return null

  const lastColon = s.lastIndexOf(':')
  let ipv4Tail = null
  if (lastColon >= 0 && s.slice(lastColon + 1).includes('.')) {
    const v4 = s.slice(lastColon + 1)
    const octets = v4.split('.').map((n) => Number.parseInt(n, 10))
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    ipv4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
    s = s.slice(0, lastColon + 1)
    if (s.endsWith(':') && !s.endsWith('::')) s = s.slice(0, -1)
  }

  const doubleParts = s.split('::')
  if (doubleParts.length > 2) return null
  const head = doubleParts[0] ? doubleParts[0].split(':').filter(Boolean) : []
  const tail = doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':').filter(Boolean) : []
  const headHextets = head.map((h) => Number.parseInt(h, 16))
  const tailHextets = tail.map((h) => Number.parseInt(h, 16))
  if (ipv4Tail) tailHextets.push(...ipv4Tail)
  const totalProvided = headHextets.length + tailHextets.length
  if (doubleParts.length === 1 && totalProvided !== 8) return null
  if (doubleParts.length === 2 && totalProvided >= 8) return null
  const zeros = new Array(8 - totalProvided).fill(0)
  return [...headHextets, ...zeros, ...tailHextets]
}

function isPrivateIpv4Hextets(hi, lo) {
  return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`)
}

export function isDisallowedIp(rawIp) {
  let ip = String(rawIp || '').trim().toLowerCase()
  const zoneIdx = ip.indexOf('%')
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx)
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1)
  if (!ip) return true
  if (net.isIPv4(ip)) return isPrivateIpv4(ip)
  const h = parseIpv6Hextets(ip)
  if (!h) return true
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0) {
    // ::/96 unspecified, ::1 loopback, ::a.b.c.d IPv4-compatible, ::ffff:0:0/96 IPv4-mapped
    if (h5 === 0) return true
    if (h5 === 0xffff) return isPrivateIpv4Hextets(h6, h7)
  }
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return isPrivateIpv4Hextets(h6, h7) // ::ffff:0:0:0/96 translated
  }
  if (h0 === 0x0064 && h1 === 0xff9b) return true // 64:ff9b::/96 & 64:ff9b:1::/48 NAT64
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return true // 100::/64 discard
  if (h0 === 0x2001 && h1 === 0x0000) return true // 2001::/32 Teredo
  if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0) return true // 2001:2::/48 benchmarking
  if (h0 === 0x2001 && (h1 & 0xfff0) === 0x0010) return true // 2001:10::/28 ORCHID
  if (h0 === 0x2001 && h1 === 0x0db8) return true // 2001:db8::/32 docs
  if (h0 === 0x2002) return true // 2002::/16 6to4
  if ((h0 & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((h0 & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((h0 & 0xffc0) === 0xfec0) return true // fec0::/10 site-local
  if ((h0 & 0xff00) === 0xff00) return true // ff00::/8 multicast
  return false
}

export function sniffMediaFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null
  if (
    buf.length >= 8
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png', kind: 'image' }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg', kind: 'image' }
  }
  if (buf.length >= 6) {
    const hdr6 = buf.subarray(0, 6).toString('ascii')
    if (hdr6 === 'GIF87a' || hdr6 === 'GIF89a') {
      return { ext: '.gif', mime: 'image/gif', kind: 'image' }
    }
  }
  if (buf.length >= 12) {
    const riff = buf.subarray(0, 4).toString('ascii')
    const webp = buf.subarray(8, 12).toString('ascii')
    if (riff === 'RIFF' && webp === 'WEBP') {
      return { ext: '.webp', mime: 'image/webp', kind: 'image' }
    }
    if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = buf.subarray(8, 12).toString('ascii')
      if (brand === 'qt  ') {
        return { ext: '.mov', mime: 'video/quicktime', kind: 'video' }
      }
      return { ext: '.mp4', mime: 'video/mp4', kind: 'video' }
    }
  }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { ext: '.webm', mime: 'video/webm', kind: 'video' }
  }
  return null
}

function pruneCacheDir(cacheDir, { maxEntries = CACHE_MAX_ENTRIES, maxTotalBytes = CACHE_MAX_TOTAL_BYTES } = {}) {
  if (!existsSync(cacheDir)) return
  const entries = []
  let totalBytes = 0
  for (const name of readdirSync(cacheDir)) {
    const abs = join(cacheDir, name)
    try {
      const st = statSync(abs)
      if (!st.isFile()) continue
      entries.push({ abs, size: st.size, mtimeMs: st.mtimeMs })
      totalBytes += st.size
    } catch {
      // ignore concurrent cleanup
    }
  }
  if (entries.length <= maxEntries && totalBytes <= maxTotalBytes) return
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
  let remaining = entries.length
  for (const item of entries) {
    if (remaining <= maxEntries && totalBytes <= maxTotalBytes) break
    try {
      unlinkSync(item.abs)
      totalBytes -= item.size
      remaining -= 1
    } catch {
      // best effort cleanup
    }
  }
}

export async function resolvePublicTarget(rawUrl, resolver = lookup) {
  let url
  try {
    url = new URL(String(rawUrl || '').trim())
  } catch (err) {
    throw new InfluencerError('ssrf-blocked', `Invalid URL: ${err?.message}`, 400)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new InfluencerError('ssrf-blocked', `Unsupported protocol: ${url.protocol}`, 400)
  }
  if (url.username || url.password) {
    throw new InfluencerError('ssrf-blocked', 'Embedded credentials in remote URL are rejected', 400)
  }
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw new InfluencerError('ssrf-blocked', `Disallowed remote port: ${url.port}`, 400)
  }
  let host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  const zoneIdx = host.indexOf('%')
  if (zoneIdx >= 0) host = host.slice(0, zoneIdx)
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    throw new InfluencerError('ssrf-blocked', 'Local and internal hostnames are blocked', 400)
  }
  if (net.isIP(host)) {
    if (isDisallowedIp(host)) {
      throw new InfluencerError('ssrf-blocked', `Disallowed private IP address: ${host}`, 400)
    }
    return { url, address: host, family: net.isIPv6(host) ? 6 : 4 }
  }
  let records
  try {
    records = await resolver(host, { all: true })
  } catch (err) {
    throw new InfluencerError('ssrf-blocked', `DNS lookup failed for ${host}: ${err?.message}`, 400)
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new InfluencerError('ssrf-blocked', `DNS returned no records for ${host}`, 400)
  }
  for (const rec of records) {
    if (isDisallowedIp(rec.address)) {
      throw new InfluencerError('ssrf-blocked', `Resolved host IP is disallowed: ${rec.address}`, 400)
    }
  }
  return { url, address: records[0].address, family: records[0].family || 4 }
}

function pinnedDownload(targetUrl, resolved, maxBytes, timeoutMs = 45_000) {
  return new Promise((resolvePromise, rejectPromise) => {
    const client = targetUrl.protocol === 'https:' ? https : http
    const sniHost = targetUrl.hostname.replace(/^\[|\]$/g, '')
    const req = client.request(
      targetUrl,
      {
        method: 'GET',
        agent: false,
        timeout: timeoutMs,
        ...(targetUrl.protocol === 'https:' ? { servername: sniHost } : {}),
        headers: { 'User-Agent': 'OmniMux-Influencer/1.0' },
        lookup: (_hostname, opts, cb) => {
          if (opts && opts.all) {
            cb(null, [{ address: resolved.address, family: resolved.family }])
          } else {
            cb(null, resolved.address, resolved.family)
          }
        },
      },
      (res) => {
        const status = res.statusCode || 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          rejectPromise(Object.assign(new Error('redirect'), { redirectLocation: res.headers.location, status }))
          return
        }
        if (status < 200 || status >= 300) {
          res.resume()
          rejectPromise(new InfluencerError('invalid-media', `Remote media returned HTTP ${status}`, 502))
          return
        }
        const rawLen = res.headers['content-length']
        if (rawLen !== undefined) {
          const declared = Number.parseInt(String(Array.isArray(rawLen) ? rawLen[0] : rawLen), 10)
          if (Number.isFinite(declared) && declared > maxBytes) {
            res.destroy()
            rejectPromise(new InfluencerError('payload-too-large', 'Remote media exceeds size cap', 413))
            return
          }
        }
        const chunks = []
        let total = 0
        res.on('data', (chunk) => {
          total += chunk.length
          if (total > maxBytes) {
            res.destroy()
            rejectPromise(new InfluencerError('payload-too-large', 'Remote media exceeds size cap', 413))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          resolvePromise({
            buffer: Buffer.concat(chunks),
            contentType: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(),
          })
        })
        res.on('error', (err) => rejectPromise(new InfluencerError('invalid-media', err.message, 502)))
      },
    )
    req.on('timeout', () => {
      req.destroy()
      rejectPromise(new InfluencerError('invalid-media', 'Remote download timed out', 504))
    })
    req.on('error', (err) => rejectPromise(new InfluencerError('invalid-media', err.message, 502)))
    req.end()
  })
}

export function createUploadManager({ dirs, getService, logger, resolver }) {
  const allowedMediaDirs = [dirs.uploadsDir, dirs.outputsDir, dirs.cacheDir]

  function toMediaUrl(absPath) {
    for (const [bucket, dir] of [
      ['uploads', dirs.uploadsDir],
      ['outputs', dirs.outputsDir],
      ['cache', dirs.cacheDir],
    ]) {
      try {
        resolveContainedPath(absPath, [dir])
        return `/omnimux/influencer/media/${bucket}/${encodeURIComponent(basename(absPath))}`
      } catch (err) {
        if (err?.code !== 'invalid-input') {
          logger?.warn?.('omnimux-influencer: toMediaUrl check failed', { error: err?.message })
        }
      }
    }
    return ''
  }

  function resolveRefToLocalOrUrl(ref, siteOrigin = 'https://omnimux.ai') {
    const raw = String(ref || '').trim()
    if (!raw) return ''
    const m = /^\/omnimux\/influencer\/media\/(uploads|outputs|cache)\/([^/?#]+)$/.exec(raw)
    if (m) {
      const bucketDir = m[1] === 'uploads' ? dirs.uploadsDir : m[1] === 'outputs' ? dirs.outputsDir : dirs.cacheDir
      return resolveContainedPath(join(bucketDir, decodeURIComponent(m[2])), [bucketDir])
    }
    if (raw.startsWith('/omnimux/influencer/static/')) {
      return raw
    }
    if (raw.startsWith('/')) {
      return `${siteOrigin.replace(/\/$/, '')}${raw}`
    }
    return raw
  }

  async function saveBase64Upload({ dataUrlOrBase64, mimeType = '', filename = 'upload', kind = 'image' }) {
    let base64Body = String(dataUrlOrBase64 || '').trim()
    let detectedMime = String(mimeType || '').split(';')[0].trim().toLowerCase()
    const dataMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(base64Body)
    if (dataMatch) {
      detectedMime = detectedMime || dataMatch[1].toLowerCase()
      base64Body = dataMatch[2]
    }
    if (!base64Body) {
      throw new InfluencerError('invalid-input', 'Missing upload file data', 400)
    }
    const buf = Buffer.from(base64Body, 'base64')
    if (buf.length === 0) {
      throw new InfluencerError('invalid-media', 'Uploaded file is empty', 400)
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      throw new InfluencerError('payload-too-large', 'Uploaded file exceeds size limit', 413)
    }
    const sniffed = sniffMediaFormat(buf)
    if (!sniffed) {
      throw new InfluencerError('unsupported-media-type', 'Unsupported uploaded media signature', 415)
    }
    const resolvedKind = sniffed.kind || (kind === 'video' || detectedMime.startsWith('video/') ? 'video' : 'image')
    const safeName = `${resolvedKind}-${Date.now()}-${randomUUID().slice(0, 8)}${sniffed.ext}`
    const targetPath = join(dirs.uploadsDir, safeName)
    writeFileSync(targetPath, buf, { mode: 0o600 })

    let metadata = null
    if (resolvedKind === 'video') {
      const mediaInspect = getService?.('mediaInspect')
      if (mediaInspect && typeof mediaInspect.inspect === 'function') {
        try {
          metadata = await mediaInspect.inspect({ path: targetPath, type: 'video' })
        } catch (err) {
          logger?.warn?.('omnimux-influencer: mediaInspect upload warning', { error: err?.message })
        }
      }
    }

    return {
      id: safeName,
      kind: resolvedKind,
      mime: sniffed.mime,
      size: buf.length,
      path: targetPath,
      url: toMediaUrl(targetPath),
      metadata,
      createdAt: Date.now(),
    }
  }

  async function importLocalFile(sourcePath, kindHint = '') {
    const abs = String(sourcePath || '').trim()
    if (!abs || !existsSync(abs)) {
      throw new InfluencerError('not-found', 'Selected local file does not exist', 404)
    }
    const st = statSync(abs)
    if (!st.isFile()) {
      throw new InfluencerError('invalid-input', 'Selected path is not a regular file', 400)
    }
    if (st.size > MAX_UPLOAD_BYTES) {
      throw new InfluencerError('payload-too-large', 'Local file exceeds 100 MiB cap', 413)
    }
    const head = Buffer.alloc(32)
    let bytesRead = 0
    const fh = await openFile(abs, 'r')
    try {
      const res = await fh.read(head, 0, head.length, 0)
      bytesRead = res.bytesRead
    } finally {
      await fh.close()
    }
    const sniffed = sniffMediaFormat(head.subarray(0, bytesRead))
    if (!sniffed) {
      throw new InfluencerError('unsupported-media-type', 'Unsupported local file media signature', 415)
    }
    const resolvedKind = sniffed.kind || (kindHint === 'video' ? 'video' : 'image')
    const destName = `${resolvedKind}-${Date.now()}-${randomUUID().slice(0, 8)}${sniffed.ext}`
    const destPath = join(dirs.uploadsDir, destName)
    copyFileSync(abs, destPath)

    let metadata = null
    const mediaInspect = getService?.('mediaInspect')
    if (mediaInspect && typeof mediaInspect.inspect === 'function') {
      try {
        metadata = await mediaInspect.inspect({ path: destPath, type: resolvedKind })
      } catch (err) {
        logger?.warn?.('omnimux-influencer: mediaInspect local import failed', { error: err?.message })
      }
    }
    return {
      id: destName,
      kind: resolvedKind,
      mime: sniffed.mime,
      size: st.size,
      path: destPath,
      url: toMediaUrl(destPath),
      metadata,
      createdAt: Date.now(),
    }
  }

  async function cacheRemoteMedia(rawUrl, kindHint = 'video', siteOrigin = 'https://omnimux.ai') {
    const resolvedInput = resolveRefToLocalOrUrl(rawUrl, siteOrigin)
    if (!resolvedInput.startsWith('http://') && !resolvedInput.startsWith('https://')) {
      return resolvedInput
    }
    let currentUrl = resolvedInput
    let result
    for (let hop = 0; hop < 3; hop += 1) {
      const target = await resolvePublicTarget(currentUrl, resolver)
      try {
        result = await pinnedDownload(target.url, target, MAX_REMOTE_BYTES)
        break
      } catch (err) {
        if (err?.redirectLocation) {
          if (hop < 2) {
            currentUrl = new URL(err.redirectLocation, target.url).toString()
            continue
          }
          throw new InfluencerError('invalid-media', 'Exceeded maximum redirects downloading media', 400)
        }
        throw err
      }
    }
    if (!result) {
      throw new InfluencerError('invalid-media', 'Exceeded maximum redirects downloading media', 400)
    }
    const sniffed = sniffMediaFormat(result.buffer)
    if (!sniffed) {
      throw new InfluencerError(
        'unsupported-media-type',
        `Remote media signature is unsupported (${result.contentType || kindHint})`,
        415,
      )
    }
    const destPath = join(dirs.cacheDir, `remote-${randomUUID().slice(0, 12)}${sniffed.ext}`)
    writeFileSync(destPath, result.buffer, { mode: 0o600 })
    pruneCacheDir(dirs.cacheDir)
    return destPath
  }

  async function openBucketStream(bucket, filename) {
    const bucketDir = bucket === 'uploads'
      ? dirs.uploadsDir
      : bucket === 'outputs'
        ? dirs.outputsDir
        : bucket === 'cache'
          ? dirs.cacheDir
          : null
    if (!bucketDir) throw new InfluencerError('not-found', 'Unknown media bucket', 404)
    const safeFile = basename(decodeURIComponent(String(filename || '')))
    if (!safeFile || safeFile === '.' || safeFile === '..') {
      throw new InfluencerError('not-found', 'Invalid media file', 404)
    }
    const targetPath = resolveContainedPath(join(bucketDir, safeFile), [bucketDir])
    if (!existsSync(targetPath)) {
      throw new InfluencerError('not-found', 'Media file not found', 404)
    }
    const ext = extname(targetPath).toLowerCase()
    const mime = MIME_BY_EXT[ext] || 'application/octet-stream'
    const fileHandle = await openFile(targetPath, 'r')
    let st = null
    try {
      st = await fileHandle.stat()
    } finally {
      await fileHandle.close()
    }
    if (!st?.isFile()) {
      throw new InfluencerError('not-found', 'Media file not found', 404)
    }
    return {
      absolutePath: targetPath,
      size: st.size,
      mime,
      createStream: () => createReadStream(targetPath),
    }
  }

  function listUploads() {
    const items = []
    if (!existsSync(dirs.uploadsDir)) return items
    return items
  }

  return {
    allowedMediaDirs,
    toMediaUrl,
    resolveRefToLocalOrUrl,
    saveBase64Upload,
    importLocalFile,
    cacheRemoteMedia,
    openBucketStream,
    listUploads,
  }
}
