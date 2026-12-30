import { PRODUCT_IMAGE_MAX_BYTES, publicFetch } from './public-fetch.js'
import { isAllowedPublicPort, isPrivateHost } from './public-host.js'
/**
 * 实物产品的商品图落盘。
 *
 * 实物导入不再启动无头浏览器：页面里的商品主图（HTML / JSON-LD / OpenGraph）
 * 才是这个品类的正文。图片以远程 URL 的形式被解析出来，但产品库的 `media[]`
 * 只接受磁盘上真实存在的绝对路径，所以这一步必须把它们真正下载下来 —— 只登记
 * URL 会让保存阶段直接以 `media-path-unavailable` 失败。
 *
 * 纪律与截图链路完全一致：
 * - 目录 `0o700`、文件 `0o600`，`tmp → fsync → rename` 原子落盘；
 * - 单张图失败只跳过这一张（电商图床挂一张不该毁掉整次导入）；
 * - 整批失败回滚本次已写入的文件并回答空列表，导入本身仍然成功。
 */
import { join } from 'node:path'
import { newRecordId } from './library.js'
import { captureOwnedMediaTarget, ensureSafeMediaDir, removeOwnedMediaFile, writeAtomicExclusive, writeWithUniqueName } from './media-fs.js'
import { mediaDirOf } from './paths.js'
import {
  hostSlug,
  randomSuffix,
  utcStampOf,
} from './screenshot-contract.js'

/** 一次导入最多沉淀多少张商品图：够做封面 + 画廊，又不至于把一批导入拖成下载器。 */
export const PRODUCT_IMAGES_MAX = 6

/** 并发下载上限，与单次商品图上限对齐。 */
export const PRODUCT_IMAGE_CONCURRENCY = 6

/** 单张图的上限。超出的图按「拿不到」处理，不做截断也不写半个文件。 */
export { PRODUCT_IMAGE_MAX_BYTES }

/** 商品图最小边长阈值（px）：过滤 16×16 菜单图标、12×14 定位针等 UI 小图。 */
export const PRODUCT_IMAGE_MIN_SIDE = 64

/** 商品图最长边阈值（px）：避免细长分割线或徽章小图进入商品画廊。 */
export const PRODUCT_IMAGE_MIN_LONG_EDGE = 120

/** 单张图的下载预算。 */
export const PRODUCT_IMAGE_TIMEOUT_MS = 8000

/** 认得出且可安全渲染的光栅图片类型 → 落盘扩展名（拒收 SVG 与非图片）。 */
export const PRODUCT_IMAGE_EXT = Object.freeze({
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
})

/**
 * Inspect magic bytes to verify a supported raster image format (PNG/JPEG/GIF/WebP/AVIF).
 *
 * @param {Buffer} buffer
 * @returns {string | null}
 */
export function sniffRasterImageExt(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return null
  if (
    buffer.length >= 8
    && buffer[0] === 0x89
    && buffer[1] === 0x50
    && buffer[2] === 0x4e
    && buffer[3] === 0x47
    && buffer[4] === 0x0d
    && buffer[5] === 0x0a
    && buffer[6] === 0x1a
    && buffer[7] === 0x0a
  ) {
    return 'png'
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpg'
  }
  // latin1 preserves each byte. ASCII decoding masks the high bit.
  if (buffer.length >= 6) {
    const hdr6 = buffer.toString('latin1', 0, 6)
    if (hdr6 === 'GIF87a' || hdr6 === 'GIF89a') return 'gif'
  }
  if (
    buffer.length >= 12
    && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp'
  }
  if (
    buffer.length >= 12
    && buffer.toString('latin1', 4, 8) === 'ftyp'
    && ['avif', 'avis'].includes(buffer.toString('latin1', 8, 12))
  ) {
    return 'avif'
  }
  return null
}

/**
 * @param {number} width
 * @param {number} height
 * @returns {{ width: number, height: number } | null}
 */
function validDims(width, height) {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0
    ? { width, height }
    : null
}

const MAX_AVIF_BOX_DEPTH = 8

/**
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
function parseJpegDimensions(buffer) {
  let offset = 2
  while (offset + 1 < buffer.length) {
    if (buffer[offset] !== 0xff) return null
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1
    if (offset >= buffer.length) return null
    const marker = buffer[offset]
    offset += 1
    if (marker === 0x00 || marker === 0xd9 || marker === 0xda) return null
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > buffer.length) return null
    const len = buffer.readUInt16BE(offset)
    if (len < 2 || offset + len > buffer.length) return null
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    if (isSof) {
      if (len < 8 || offset + 7 > buffer.length) return null
      return validDims(buffer.readUInt16BE(offset + 5), buffer.readUInt16BE(offset + 3))
    }
    offset += len
  }
  return null
}

/**
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
function parseWebpDimensions(buffer) {
  if (buffer.length < 20) return null
  const chunk = buffer.toString('latin1', 12, 16)
  if (chunk === 'VP8X' && buffer.length >= 30) {
    return validDims(1 + buffer.readUIntLE(24, 3), 1 + buffer.readUIntLE(27, 3))
  }
  if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21)
    return validDims(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))
  }
  if (
    chunk === 'VP8 '
    && buffer.length >= 30
    && (buffer[20] & 1) === 0
    && buffer[23] === 0x9d
    && buffer[24] === 0x01
    && buffer[25] === 0x2a
  ) {
    return validDims(buffer.readUInt16LE(26) & 0x3fff, buffer.readUInt16LE(28) & 0x3fff)
  }
  return null
}

/**
 * Collect valid AVIF `ispe` box dimensions within bounded recursion depth.
 * If multiple `ispe` boxes disagree (for example a thumbnail item before the
 * primary image item), returns `null` so real photos are never falsely dropped.
 *
 * @param {Buffer} buffer
 * @param {number} start
 * @param {number} end
 * @param {number} depth
 * @param {Array<{ width: number, height: number }>} found
 */
function collectAvifIspeBoxes(buffer, start, end, depth, found) {
  if (depth > MAX_AVIF_BOX_DEPTH) return
  let offset = start
  while (offset + 8 <= end) {
    const rawSize = buffer.readUInt32BE(offset)
    const type = buffer.toString('latin1', offset + 4, offset + 8)
    const boxEnd = rawSize === 0 ? end : offset + rawSize
    if (rawSize === 1 || boxEnd < offset + 8 || boxEnd > end) return
    const payload = offset + 8
    if (type === 'ispe') {
      if (boxEnd - payload >= 12 && buffer[payload] === 0) {
        const dims = validDims(buffer.readUInt32BE(payload + 4), buffer.readUInt32BE(payload + 8))
        if (dims) found.push(dims)
      }
    } else if (type === 'meta') {
      if (boxEnd - payload >= 4 && buffer[payload] === 0) {
        collectAvifIspeBoxes(buffer, payload + 4, boxEnd, depth + 1, found)
      }
    } else if (type === 'iprp' || type === 'ipco') {
      collectAvifIspeBoxes(buffer, payload, boxEnd, depth + 1, found)
    }
    offset = boxEnd
  }
}

/**
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
function parseAvifDimensions(buffer) {
  /** @type {Array<{ width: number, height: number }>} */
  const found = []
  collectAvifIspeBoxes(buffer, 0, buffer.length, 0, found)
  if (found.length === 0) return null
  const first = found[0]
  for (let i = 1; i < found.length; i += 1) {
    if (found[i].width !== first.width || found[i].height !== first.height) return null
  }
  return first
}

/**
 * Parse raster image pixel dimensions from container headers (PNG, GIF, JPEG, WebP, AVIF).
 * Returns `null` for truncated stubs, ambiguous multi-item AVIF containers, or unsupported layouts.
 *
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number } | null}
 */
export function sniffRasterImageDimensions(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 10) return null
  const ext = sniffRasterImageExt(buffer)
  if (ext === 'png') {
    if (buffer.length < 24 || buffer.toString('latin1', 12, 16) !== 'IHDR') return null
    return validDims(buffer.readUInt32BE(16), buffer.readUInt32BE(20))
  }
  if (ext === 'gif') {
    return validDims(buffer.readUInt16LE(6), buffer.readUInt16LE(8))
  }
  if (ext === 'jpg') return parseJpegDimensions(buffer)
  if (ext === 'webp') return parseWebpDimensions(buffer)
  if (ext === 'avif') return parseAvifDimensions(buffer)
  return null
}

/**
 * @param {{ width: number, height: number } | null | undefined} dims
 * @returns {boolean}
 */
export function isTinyProductImage(dims) {
  if (!dims) return false
  return Math.min(dims.width, dims.height) < PRODUCT_IMAGE_MIN_SIDE
    || Math.max(dims.width, dims.height) < PRODUCT_IMAGE_MIN_LONG_EDGE
}

/**
 * 归一化候选图片地址：只留 http(s)、去重、按出现顺序截断。
 * @param {unknown} value
 * @returns {string[]}
 */
export function productImageUrls(value) {
  const list = Array.isArray(value) ? value : []
  const out = []
  const seen = new Set()
  for (const row of list) {
    const url = typeof row === 'string' ? row.trim() : ''
    if (!/^https?:\/\//i.test(url)) continue
    if (seen.has(url)) continue
    seen.add(url)
    out.push(url)
    if (out.length >= PRODUCT_IMAGES_MAX) break
  }
  return out
}

/**
 * 商品图的落盘文件名：`product-<host>-<n>-<stamp>-<rand>.<ext>`。
 * 前缀与截图链路的 `site-` 区分开，`viewportKindOf` 不会把商品图误认成首屏截图。
 *
 * @param {string} host
 * @param {number} index 从 1 开始
 * @param {string} ext
 * @param {string} [stamp]
 * @param {string} [rand]
 * @returns {string}
 */
export function buildProductImageName(host, index, ext, stamp, rand) {
  const at = typeof stamp === 'string' && stamp ? stamp : utcStampOf()
  const tail = typeof rand === 'string' && rand ? rand : randomSuffix()
  const slot = String(Math.max(1, Math.trunc(Number(index)) || 1)).padStart(2, '0')
  const suffix = typeof ext === 'string' && ext ? ext : 'jpg'
  return `product-${hostSlug(host)}-${slot}-${at}-${tail}.${suffix}`
}

/**
 * Cancel an unread or rejected image body stream without masking caller fallbacks.
 *
 * @param {{ cancel?: (reason?: unknown) => Promise<void> } | null | undefined} stream
 * @param {unknown} [reason]
 * @returns {Promise<void>}
 */
async function cancelStream(stream, reason) {
  if (!stream || typeof stream.cancel !== 'function') return
  try {
    await stream.cancel(reason)
  } catch (error) {
    console.warn('[omnimux-products] image stream cancel failed:', error?.message || error)
  }
}

/**
 * 从一个响应里读出图片本体。类型不认识、空体、超大一律回答 null。
 *
 * @param {{ ok?: boolean, headers?: { get?: Function }, arrayBuffer?: Function } | null | undefined} response
 * @param {number} maxBytes
 * @returns {Promise<{ buffer: Buffer, ext: string } | null>}
 */
async function readImageResponse(response, maxBytes) {
  if (!response || response.ok === false) {
    await cancelStream(response?.body)
    return null
  }
  const mime = String(response.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (!Object.hasOwn(PRODUCT_IMAGE_EXT, mime)) {
    await cancelStream(response.body)
    return null
  }
  const declared = Number(response.headers?.get?.('content-length') ?? NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await cancelStream(response.body)
    return null
  }
  if (!response.body?.getReader) return null
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new Error('image response exceeds byte limit')
      chunks.push(value)
    }
  } catch (error) {
    await cancelStream(reader, error)
    return null
  } finally {
    reader.releaseLock()
  }
  const buffer = Buffer.concat(chunks, size)
  if (buffer.length === 0 || buffer.length > maxBytes) return null
  const sniffedExt = sniffRasterImageExt(buffer)
  if (!sniffedExt) return null
  if (isTinyProductImage(sniffRasterImageDimensions(buffer))) return null
  return { buffer, ext: sniffedExt }
}

/**
 * 下载单张商品图。任何失败（超时、网络错、类型不认识、过大）都只是「这张拿不到」。
 *
 * @param {Function} fetcher
 * @param {string} url
 * @param {{ timeoutMs?: number, maxBytes?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<{ buffer: Buffer, ext: string } | null>}
 */
async function downloadImage(fetcher, url, opts = {}) {
  if (opts.signal?.aborted) return null
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Number(opts.timeoutMs) : PRODUCT_IMAGE_TIMEOUT_MS
  const maxBytes = Number.isFinite(opts.maxBytes) ? Number(opts.maxBytes) : PRODUCT_IMAGE_MAX_BYTES
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer = null
  const onCallerAbort = () => { controller?.abort() }
  if (controller && opts.signal) {
    if (opts.signal.aborted) controller.abort()
    else opts.signal.addEventListener?.('abort', onCallerAbort, { once: true })
  }
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => { controller.abort() }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  }
  try {
    let target = new URL(url)
    const visited = new Set()
    for (let hop = 0; hop <= 5; hop += 1) {
      if (opts.signal?.aborted) return null
      if (
        !['http:', 'https:'].includes(target.protocol)
        || target.username
        || target.password
        || !isAllowedPublicPort(target.protocol, target.port)
        || isPrivateHost(target.hostname)
        || visited.has(target.href)
      ) {
        return null
      }
      visited.add(target.href)
      const response = await fetcher(target.href, {
        redirect: 'manual',
        headers: { accept: 'image/*' },
        ...(controller ? { signal: controller.signal } : {}),
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers?.get?.('location')
        await cancelStream(response.body)
        if (!location) return null
        target = new URL(location, target)
        continue
      }
      return await readImageResponse(response, maxBytes)
    }
    return null
  } catch (error) {
    if (opts.signal?.aborted || controller?.signal?.aborted) {
      console.warn('[omnimux-products] product image download aborted:', error?.message || error)
    }
    return null
  } finally {
    if (timer) clearTimeout(timer)
    opts.signal?.removeEventListener?.('abort', onCallerAbort)
  }
}

/**
 * 原子写入：临时文件 → fsync → close → 显式权限 → rename，异常时回收 .tmp。
 *
 * @param {string} file
 * @param {Buffer} buffer
 * @param {{ open?: typeof open, chmod?: typeof chmod, rename?: typeof rename, rm?: typeof rm }} [deps]
 * @returns {Promise<void>}
 */
export async function writeAtomic(file, buffer, deps = {}) {
  return writeAtomicExclusive(file, buffer, deps)
}

/**
 * 把本次已经写下的且经所有权核验的文件删掉。回收失败不掩盖真正的失败。
 * @param {ReadonlyArray<{ real_path?: string, dev?: number | bigint, ino?: number | bigint, dirPath?: string, dirIdentity?: { dev: number | bigint, ino: number | bigint }, trustedRoot?: string }>} entries
 * @returns {Promise<void>}
 */
async function rollbackImages(entries) {
  for (const entry of Array.isArray(entries) ? entries : []) {
    await removeOwnedMediaFile(entry)
  }
}

/**
 * Download candidate product images concurrently into memory, preserving their
 * original candidate index so gallery slots match page order.
 *
 * @param {{
 *   images?: unknown,
 *   fetcher?: Function,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   signal?: AbortSignal,
 *   concurrency?: number,
 * }} [args]
 * @returns {Promise<Array<{ index: number, buffer: Buffer, ext: string }>>}
 */
export async function downloadProductImages(args = {}) {
  if (args.signal?.aborted) return []
  const urls = productImageUrls(args.images)
  if (urls.length === 0) return []
  const fetcher = args.fetcher ?? publicFetch
  if (typeof fetcher !== 'function') return []

  const rawLimit = Number.isFinite(args.concurrency) ? Math.trunc(Number(args.concurrency)) : PRODUCT_IMAGE_CONCURRENCY
  const limit = Math.max(1, Math.min(rawLimit, urls.length))
  /** @type {Array<{ index: number, buffer: Buffer, ext: string } | null>} */
  const slots = new Array(urls.length).fill(null)
  let cursor = 0

  const worker = async () => {
    while (true) {
      if (args.signal?.aborted) return
      const index = cursor
      if (index >= urls.length) return
      cursor += 1
      const downloaded = await downloadImage(fetcher, urls[index], {
        timeoutMs: args.timeoutMs,
        maxBytes: args.maxBytes,
        signal: args.signal,
      })
      if (args.signal?.aborted) return
      if (downloaded) {
        slots[index] = { index, buffer: downloaded.buffer, ext: downloaded.ext }
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()))
  if (args.signal?.aborted) return []
  return slots.filter((item) => item !== null)
}

/**
 * Atomically persist previously downloaded raster images into `mediaDir` with
 * ownership verification and full batch rollback on error or abort.
 *
 * @param {{
 *   downloaded?: ReadonlyArray<{ index: number, buffer: Buffer, ext: string }>,
 *   url?: string,
 *   host?: string,
 *   paths?: { mediaDir?: string, libraryFile?: string, trustedRoot?: string },
 *   mediaDir?: string,
 *   trustedRoot?: string,
 *   signal?: AbortSignal,
 *   deps?: { write?: (file: string, buffer: Buffer) => Promise<void>, open?: typeof open, chmod?: typeof chmod, rename?: typeof rename, rm?: typeof rm },
 * }} [args]
 * @returns {Promise<Array<{ id: string, real_path: string, original_name: string }>>}
 */
export async function persistDownloadedProductImages(args = {}) {
  if (args.signal?.aborted) return []
  const items = Array.isArray(args.downloaded) ? args.downloaded.filter((item) => item && item.buffer && item.ext) : []
  if (items.length === 0) return []

  const dir = args.mediaDir ?? mediaDirOf(args.paths)
  if (!dir) return []

  const host = args.host ?? hostOf(args.url)
  const trustedRoot = args.trustedRoot ?? args.paths?.trustedRoot
  const hasCustomWrite = typeof args.deps?.write === 'function'
  /** @type {Array<{ id: string, real_path: string, original_name: string }>} */
  const entries = []
  /** @type {Array<{ real_path: string }>} */
  const cleanupTargets = []

  try {
    await ensureSafeMediaDir(dir, { trustedRoot })
  } catch (error) {
    console.warn('[omnimux-products] product image directory check failed:', error?.message || error)
    return []
  }

  try {
    for (const item of items) {
      if (args.signal?.aborted) {
        await rollbackImages(cleanupTargets)
        return []
      }
      // Re-verify parent directory before each atomic write and bind writeAtomic to its canonical identity.
      const verifiedDir = await ensureSafeMediaDir(dir, { trustedRoot })
      const write = hasCustomWrite
        ? args.deps.write
        : (file, buffer) => writeAtomic(file, buffer, {
            ...args.deps,
            trustedRoot,
            expectedDirIdentity: { dev: verifiedDir.dev, ino: verifiedDir.ino },
          })

      const slotIndex = Number.isInteger(item.index) ? item.index : entries.length
      const { name, realPath, receipt } = await writeWithUniqueName(
        () => {
          const candidateName = buildProductImageName(host, slotIndex + 1, item.ext)
          return {
            name: candidateName,
            realPath: join(dir, candidateName),
            canonicalPath: join(verifiedDir.dirReal, candidateName),
          }
        },
        async (_candidateTarget, candidate) => {
          if (args.signal?.aborted) {
            const abortErr = new Error('aborted')
            abortErr.name = 'AbortError'
            throw abortErr
          }
          return write(candidate.realPath, item.buffer)
        },
      )
      const ownedTarget = !hasCustomWrite && receipt?.dev != null && receipt?.ino != null
        ? {
            real_path: receipt.path,
            dev: receipt.dev,
            ino: receipt.ino,
            dirPath: receipt.dirPath ?? dir,
            dirIdentity: receipt.dirIdentity,
            trustedRoot,
          }
        : await captureOwnedMediaTarget(realPath, {
            dirPath: dir,
            expectedDirIdentity: { dev: verifiedDir.dev, ino: verifiedDir.ino },
            trustedRoot,
          })
      if (ownedTarget) cleanupTargets.push(ownedTarget)
      if (args.signal?.aborted) {
        await rollbackImages(cleanupTargets)
        return []
      }
      entries.push({ id: newRecordId('med'), real_path: realPath, original_name: name })
    }
    return entries
  } catch (error) {
    console.warn('[omnimux-products] product image persistence aborted or failed:', error?.message || error)
    await rollbackImages(cleanupTargets)
    return []
  }
}

/**
 * 下载并落盘商品图（并发下载，原子落盘）。
 *
 * @param {{
 *   images?: unknown,
 *   url?: string,
 *   host?: string,
 *   paths?: { mediaDir?: string, libraryFile?: string },
 *   mediaDir?: string,
 *   fetcher?: Function,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   concurrency?: number,
 *   signal?: AbortSignal,
 *   deps?: { write?: (file: string, buffer: Buffer) => Promise<void>, open?: typeof open, chmod?: typeof chmod, rename?: typeof rename, rm?: typeof rm },
 * }} [args]
 * @returns {Promise<Array<{ id: string, real_path: string, original_name: string }>>}
 */
export async function persistProductImages(args = {}) {
  if (args.signal?.aborted) return []
  const urls = productImageUrls(args.images)
  if (urls.length === 0) return []

  const dir = args.mediaDir ?? mediaDirOf(args.paths)
  if (!dir) return []

  const fetcher = args.fetcher ?? publicFetch
  if (typeof fetcher !== 'function') return []

  const trustedRoot = args.trustedRoot ?? args.paths?.trustedRoot
  try {
    await ensureSafeMediaDir(dir, { trustedRoot })
  } catch (error) {
    console.warn('[omnimux-products] product image directory check failed:', error?.message || error)
    return []
  }

  const downloaded = await downloadProductImages({
    images: urls,
    fetcher,
    timeoutMs: args.timeoutMs,
    maxBytes: args.maxBytes,
    concurrency: args.concurrency,
    signal: args.signal,
  })
  if (args.signal?.aborted || downloaded.length === 0) return []

  return persistDownloadedProductImages({
    downloaded,
    url: args.url,
    host: args.host,
    paths: args.paths,
    mediaDir: dir,
    trustedRoot,
    signal: args.signal,
    deps: args.deps,
  })
}

/**
 * @param {unknown} url
 * @returns {string}
 */
function hostOf(url) {
  try {
    return new URL(String(url ?? '')).hostname
  } catch {
    return 'shop'
  }
}
