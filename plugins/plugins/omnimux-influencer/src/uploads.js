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
import {
  BROWSER_BASE64_UPLOAD_MAX_BYTES,
  BYTES_PER_MB,
  DEFAULT_UNBOUNDED_TRANSPORT_MAX_MB,
  validateMediaAsset,
} from './domain/media-contract.js'

const MAX_REMOTE_BYTES = DEFAULT_UNBOUNDED_TRANSPORT_MAX_MB * BYTES_PER_MB
const MAX_UPLOAD_BYTES = BROWSER_BASE64_UPLOAD_MAX_BYTES
const CACHE_MAX_ENTRIES = 100
const CACHE_MAX_TOTAL_BYTES = 256 * 1024 * 1024

const MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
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
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { ext: '.bmp', mime: 'image/bmp', kind: 'image' }
  }
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00)
    || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) {
    return { ext: '.tif', mime: 'image/tiff', kind: 'image' }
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
      const majorBrand = buf.subarray(8, 12).toString('ascii').toLowerCase()
      const compatLimit = Math.min(buf.length, 64)
      const compatBrands = []
      for (let off = 16; off + 4 <= compatLimit; off += 4) {
        compatBrands.push(buf.subarray(off, off + 4).toString('ascii').toLowerCase())
      }
      const allBrands = [majorBrand, ...compatBrands]
      // Check HEIC/HEIF ISO-BMFF brands before QuickTime/MP4 so HEIC images are never misclassified as video/mp4
      if (allBrands.some((b) => b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx')) {
        return { ext: '.heic', mime: 'image/heic', kind: 'image' }
      }
      if (allBrands.some((b) => b === 'heif' || b === 'mif1' || b === 'msf1')) {
        return { ext: '.heif', mime: 'image/heif', kind: 'image' }
      }
      if (majorBrand === 'qt  ') {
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
    if (raw.startsWith('/omnimux/assets/library/preview')) {
      let parsed
      try {
        parsed = new URL(raw, 'http://local.invalid')
      } catch {
        throw new InfluencerError('invalid-input', 'Invalid asset library preview URL', 400)
      }
      if (parsed.pathname === '/omnimux/assets/library/preview') {
        if (String(parsed.searchParams.get('path') || '').trim()) {
          throw new InfluencerError('invalid-input', 'Sub-path asset previews cannot be used as root media files', 400)
        }
        const assetId = String(parsed.searchParams.get('id') || '').trim()
        const fileId = String(parsed.searchParams.get('file') || '').trim()
        const assetLib = getService?.('assetLibrary')
        const asset = assetId && typeof assetLib?.getAsset === 'function' ? assetLib.getAsset(assetId) : null
        const files = Array.isArray(asset?.files) ? asset.files : []
        const targetFile = (fileId ? files.find((f) => f.id === fileId) : null)
          || asset?.cover
          || files.find((f) => f.kind === 'image')
          || files[0]
        const localPath = String(targetFile?.real_path || targetFile?.path || '').trim()
        if (localPath && existsSync(localPath)) {
          return localPath
        }
        throw new InfluencerError('not-found', 'Asset library file not found', 404)
      }
    }
    if (raw.startsWith('/')) {
      return `${siteOrigin.replace(/\/$/, '')}${raw}`
    }
    return raw
  }

  function assertSlotValidation(assetDesc, slotContract, kindHint, { viaBrowserUpload = false } = {}) {
    if (!slotContract) return
    const check = validateMediaAsset(assetDesc, slotContract, {
      kind: kindHint || assetDesc.kind || 'image',
      viaBrowserUpload,
    })
    if (check.valid) return
    if (check.code === 'mime-unsupported') {
      throw new InfluencerError(
        'unsupported-media-type',
        `Media format ${check.params.mime} is not supported by selected model (allowed: ${check.params.formats})`,
        415,
        check.params,
      )
    }
    if (check.code === 'browser-upload-too-large') {
      throw new InfluencerError(
        'payload-too-large',
        `File size (${check.params.sizeMb} MB) exceeds browser upload cap (${check.params.browserMaxMb} MB); use local file picker instead`,
        413,
        check.params,
      )
    }
    if (check.code === 'file-too-large') {
      const op = check.params.maxSizeExclusive ? '<' : '<='
      throw new InfluencerError(
        'payload-too-large',
        `File size (${check.params.sizeMb} MB) exceeds model limit (${op} ${check.params.maxSizeMb} MB)`,
        413,
        check.params,
      )
    }
    if (check.code === 'video-too-short' || check.code === 'video-too-long') {
      throw new InfluencerError(
        'invalid-media',
        `Video duration (${check.params.durationSec}s) is outside model bounds`,
        400,
        check.params,
      )
    }
    throw new InfluencerError('invalid-input', 'Selected model does not accept this reference media slot', 400, check.params)
  }

  async function probeLocalAsset(filePath) {
    const abs = String(filePath || '').trim()
    if (!abs || !existsSync(abs)) {
      throw new InfluencerError('not-found', 'Local media file does not exist', 404)
    }
    const st = statSync(abs)
    if (!st.isFile()) {
      throw new InfluencerError('invalid-input', 'Path is not a regular file', 400)
    }
    const head = Buffer.alloc(64)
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
    return {
      path: abs,
      sizeBytes: st.size,
      mime: sniffed.mime,
      ext: sniffed.ext,
      kind: sniffed.kind,
      sniffed,
    }
  }

  async function inspectAndValidateVideo(filePath, resolvedKind, sizeBytes, mime, slotContract, { viaBrowserUpload = false, cleanupOnError = false } = {}) {
    let metadata = null
    const mediaInspect = getService?.('mediaInspect')
    if (mediaInspect && typeof mediaInspect.inspect === 'function' && resolvedKind === 'video') {
      try {
        metadata = await mediaInspect.inspect({ path: filePath, type: 'video' })
      } catch (err) {
        logger?.warn?.('omnimux-influencer: mediaInspect warning', { error: err?.message })
      }
    }
    const durationSec = Number(metadata?.durationSec ?? metadata?.duration)
    if (slotContract && resolvedKind === 'video' && Number.isFinite(durationSec)) {
      try {
        assertSlotValidation(
          { sizeBytes, mime, kind: resolvedKind, durationSec },
          slotContract,
          'video',
          { viaBrowserUpload },
        )
      } catch (err) {
        if (cleanupOnError) {
          try {
            unlinkSync(filePath)
          } catch (unlinkErr) {
            logger?.warn?.('omnimux-influencer: cleanup invalid video failed', { error: unlinkErr?.message })
          }
        }
        throw err
      }
    }
    return metadata
  }

  async function validateResolvedLocalFile(filePath, kindHint = 'image', slotContract = null) {
    if (slotContract && !slotContract.supported) {
      throw new InfluencerError('invalid-input', 'Selected model does not support this reference media slot', 400)
    }
    const localMeta = await probeLocalAsset(filePath)
    const resolvedKind = localMeta.kind || (kindHint === 'video' ? 'video' : 'image')
    if (slotContract) {
      assertSlotValidation(localMeta, slotContract, resolvedKind, { viaBrowserUpload: false })
    }
    await inspectAndValidateVideo(filePath, resolvedKind, localMeta.sizeBytes, localMeta.mime, slotContract, {
      viaBrowserUpload: false,
      cleanupOnError: false,
    })
    return localMeta
  }

  async function saveBase64Upload({ dataUrlOrBase64, mimeType = '', filename = 'upload', kind = 'image', slotContract = null }) {
    if (slotContract && !slotContract.supported) {
      throw new InfluencerError('invalid-input', 'Selected model does not support this reference media slot', 400)
    }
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
      throw new InfluencerError(
        'payload-too-large',
        slotContract?.maxSizeMb && slotContract.maxSizeMb > 100
          ? `Uploaded file exceeds 100 MB browser upload cap; choose local file picker for up to ${slotContract.maxSizeMb} MB`
          : 'Uploaded file exceeds size limit',
        413,
      )
    }
    const sniffed = sniffMediaFormat(buf)
    if (!sniffed) {
      throw new InfluencerError('unsupported-media-type', 'Unsupported uploaded media signature', 415)
    }
    const resolvedKind = sniffed.kind || (kind === 'video' || detectedMime.startsWith('video/') ? 'video' : 'image')
    assertSlotValidation(
      { sizeBytes: buf.length, mime: sniffed.mime, kind: resolvedKind },
      slotContract,
      resolvedKind,
      { viaBrowserUpload: true },
    )
    const safeName = `${resolvedKind}-${Date.now()}-${randomUUID().slice(0, 8)}${sniffed.ext}`
    const targetPath = join(dirs.uploadsDir, safeName)
    writeFileSync(targetPath, buf, { mode: 0o600 })

    const metadata = await inspectAndValidateVideo(targetPath, resolvedKind, buf.length, sniffed.mime, slotContract, {
      viaBrowserUpload: true,
      cleanupOnError: true,
    })

    return {
      id: safeName,
      kind: resolvedKind,
      mime: sniffed.mime,
      size: buf.length,
      sizeBytes: buf.length,
      path: targetPath,
      url: toMediaUrl(targetPath),
      metadata,
      createdAt: Date.now(),
    }
  }

  async function importLocalFile(sourcePath, kindHint = '', { slotContract = null } = {}) {
    if (slotContract && !slotContract.supported) {
      throw new InfluencerError('invalid-input', 'Selected model does not support this reference media slot', 400)
    }
    const abs = String(sourcePath || '').trim()
    if (!abs || !existsSync(abs)) {
      throw new InfluencerError('not-found', 'Selected local file does not exist', 404)
    }
    const st = statSync(abs)
    if (!st.isFile()) {
      throw new InfluencerError('invalid-input', 'Selected path is not a regular file', 400)
    }
    if (!slotContract?.maxSizeBytes && st.size > MAX_REMOTE_BYTES) {
      throw new InfluencerError('payload-too-large', 'Local file exceeds safety size cap', 413)
    }
    const head = Buffer.alloc(64)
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
    assertSlotValidation(
      { sizeBytes: st.size, mime: sniffed.mime, kind: resolvedKind },
      slotContract,
      resolvedKind,
      { viaBrowserUpload: false },
    )
    const destName = `${resolvedKind}-${Date.now()}-${randomUUID().slice(0, 8)}${sniffed.ext}`
    const destPath = join(dirs.uploadsDir, destName)
    copyFileSync(abs, destPath)

    const metadata = await inspectAndValidateVideo(destPath, resolvedKind, st.size, sniffed.mime, slotContract, {
      viaBrowserUpload: false,
      cleanupOnError: true,
    })
    return {
      id: destName,
      kind: resolvedKind,
      mime: sniffed.mime,
      size: st.size,
      sizeBytes: st.size,
      path: destPath,
      url: toMediaUrl(destPath),
      metadata,
      createdAt: Date.now(),
    }
  }

  async function cacheRemoteMedia(rawUrl, kindHint = 'video', siteOrigin = 'https://omnimux.ai', { slotContract = null } = {}) {
    if (slotContract && !slotContract.supported) {
      throw new InfluencerError('invalid-input', 'Selected model does not support this reference media slot', 400)
    }
    const resolvedInput = resolveRefToLocalOrUrl(rawUrl, siteOrigin)
    if (!resolvedInput.startsWith('http://') && !resolvedInput.startsWith('https://')) {
      if (existsSync(resolvedInput)) {
        await validateResolvedLocalFile(resolvedInput, kindHint, slotContract)
      }
      return resolvedInput
    }
    const maxBytes = slotContract?.maxSizeBytes
      ? (slotContract.maxSizeExclusive ? Math.max(0, slotContract.maxSizeBytes - 1) : slotContract.maxSizeBytes)
      : MAX_REMOTE_BYTES
    let currentUrl = resolvedInput
    let result
    for (let hop = 0; hop < 3; hop += 1) {
      const target = await resolvePublicTarget(currentUrl, resolver)
      try {
        result = await pinnedDownload(target.url, target, maxBytes)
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
    assertSlotValidation(
      { sizeBytes: result.buffer.length, mime: sniffed.mime, kind: sniffed.kind || kindHint },
      slotContract,
      kindHint,
      { viaBrowserUpload: false },
    )
    const destPath = join(dirs.cacheDir, `remote-${randomUUID().slice(0, 12)}${sniffed.ext}`)
    writeFileSync(destPath, result.buffer, { mode: 0o600 })
    await inspectAndValidateVideo(destPath, sniffed.kind || kindHint, result.buffer.length, sniffed.mime, slotContract, {
      viaBrowserUpload: false,
      cleanupOnError: true,
    })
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
    probeLocalAsset,
    validateResolvedLocalFile,
    assertSlotValidation,
    saveBase64Upload,
    importLocalFile,
    cacheRemoteMedia,
    openBucketStream,
    listUploads,
  }
}
