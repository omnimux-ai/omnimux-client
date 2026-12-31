/**
 * 草稿媒体登记表：让「创建态」也能看到刚暂存的文件、文件夹与文本预览。
 *
 * 这一层只登记「id → 绝对路径」，不做持久化、不改任何写语义：重启即空，条目过期
 * 自动淘汰。安全边界与另一条通路一致 —— 只接受 id，且路径必须落在本插件媒体目录
 * 内，拒绝符号链接、目录穿越及非安全格式。
 */
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { ProductsError } from './errors.js'
import { scanProductDir } from './library.js'
import { TEXT_FILE_MAX_BYTES, extOf, isTextPreviewExt, normalizeSubPath, previewMimeOf } from './media-types.js'

/** 最多记住多少条（足够多轮暂存与导入使用）。 */
export const DRAFT_MEDIA_MAX = 200

/** 草稿媒体的存活时间：未保存草稿的缩略图属会话级资产。 */
export const DRAFT_MEDIA_TTL_MS = 15 * 60 * 1000

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })

/**
 * @param {{
 *   mediaDir?: string,
 *   ttlMs?: number,
 *   max?: number,
 *   now?: () => number,
 * }} [opts]
 */
export function createDraftMediaRegistry(opts = {}) {
  const mediaDir = typeof opts.mediaDir === 'string' ? opts.mediaDir : ''
  const ttlMs = Number.isFinite(opts.ttlMs) ? Number(opts.ttlMs) : DRAFT_MEDIA_TTL_MS
  const max = Number.isFinite(opts.max) ? Number(opts.max) : DRAFT_MEDIA_MAX
  const now = typeof opts.now === 'function' ? opts.now : Date.now

  /** @type {Map<string, { realPath: string, at: number }>} */
  const entries = new Map()

  function sweep(at) {
    for (const [id, row] of entries) {
      if (at - row.at >= ttlMs) entries.delete(id)
    }
  }

  function resolveContainedRoot(mediaId) {
    if (!mediaDir) return null
    const id = typeof mediaId === 'string' ? mediaId : ''
    if (!id) return null
    sweep(now())
    const row = entries.get(id)
    if (!row) return null

    const base = resolve(mediaDir)
    const canonicalBase = (() => {
      try { return realpathSync(base) } catch { return base }
    })()
    const target = resolve(row.realPath)
    if (
      target !== base && !target.startsWith(base + sep)
      && target !== canonicalBase && !target.startsWith(canonicalBase + sep)
    ) return null
    if (!existsSync(target)) return null
    let st
    try { st = lstatSync(target) } catch { return null }
    if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) return null
    let canonicalTarget
    try { canonicalTarget = realpathSync(target) } catch { return null }
    if (canonicalTarget !== canonicalBase && !canonicalTarget.startsWith(canonicalBase + sep)) return null
    return { rawTarget: target, canonicalTarget, isDirectory: st.isDirectory(), size: Number(st.size) || 0 }
  }

  function resolveContainedChild(rootReal, subPath) {
    const cleaned = normalizeSubPath(subPath)
    if (cleaned === null) throw new ProductsError('path-denied', 'invalid sub path')
    if (cleaned === '') return rootReal
    const parts = cleaned.split('/')
    let cur = rootReal
    for (let i = 0; i < parts.length; i += 1) {
      cur = join(cur, parts[i])
      let st
      try { st = lstatSync(cur) } catch { throw new ProductsError('path-not-found', 'sub path does not exist') }
      if (st.isSymbolicLink()) throw new ProductsError('path-denied', 'symlinked sub path is not allowed')
      if (i < parts.length - 1 && !st.isDirectory()) throw new ProductsError('path-not-dir', 'ancestor segment is not a directory')
    }
    let real
    try { real = realpathSync(cur) } catch { throw new ProductsError('path-not-found', 'sub path does not exist') }
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new ProductsError('path-denied', 'sub path escapes draft directory')
    }
    return real
  }

  /**
   * 登记一次导入或暂存携带的媒体行。没有 id 或没有路径的行直接跳过。
   * @param {Array<{ id?: unknown, real_path?: unknown }> | null | undefined} media
   * @returns {number} 本次登记的条数
   */
  function register(media) {
    if (!mediaDir) return 0
    const list = Array.isArray(media) ? media : []
    const at = now()
    sweep(at)
    let added = 0
    for (const row of list) {
      const id = typeof row?.id === 'string' ? row.id : ''
      const realPath = typeof row?.real_path === 'string' ? row.real_path : ''
      if (!id || !realPath) continue
      entries.set(id, { realPath, at })
      added += 1
    }
    while (entries.size > max) {
      const oldest = entries.keys().next().value
      entries.delete(oldest)
    }
    return added
  }

  /**
   * id (+ optional subPath) → 可读流信息（支持图片、视频、音频）。
   * 命中不到、过期、越界、文件不存在或类型不可预览时回答 `null`，由调用方回 404。
   * @param {unknown} mediaId
   * @param {string} [subPath]
   * @returns {{ absolutePath: string, mime: string, size: number } | null}
   */
  function resolvePreview(mediaId, subPath = '') {
    const root = resolveContainedRoot(mediaId)
    if (!root) return null
    const cleaned = normalizeSubPath(subPath)
    if (cleaned === null) return null
    let target = root.canonicalTarget
    let displayPath = root.rawTarget
    if (root.isDirectory) {
      if (!cleaned) return null
      try {
        target = resolveContainedChild(root.canonicalTarget, cleaned)
        displayPath = target
      } catch { return null }
    } else if (cleaned) {
      return null
    }
    let st
    try { st = statSync(target) } catch { return null }
    if (!st.isFile()) return null
    const mime = previewMimeOf(target)
    if (!mime) return null
    return { absolutePath: displayPath, mime, size: Number(st.size) || 0, mtimeMs: Number(st.mtimeMs) || 0 }
  }

  /**
   * 单层列举草稿文件夹内容。
   * @param {unknown} mediaId
   * @param {string} [subPath]
   */
  function listEntries(mediaId, subPath = '') {
    const root = resolveContainedRoot(mediaId)
    if (!root) throw new ProductsError('draft-media-not-found', 'draft media not found')
    if (!root.isDirectory) throw new ProductsError('path-not-dir', 'draft material is not a directory')
    const cleaned = normalizeSubPath(subPath)
    if (cleaned === null) throw new ProductsError('path-denied', 'invalid sub path')
    const targetDir = resolveContainedChild(root.canonicalTarget, cleaned)
    return {
      media_id: String(mediaId),
      source: 'managed',
      path: cleaned,
      entries: scanProductDir(targetDir, cleaned),
    }
  }

  /**
   * 只读读取草稿文本文件（限 UTF-8、无 NUL、<= 2 MiB）。
   * @param {unknown} mediaId
   * @param {string} [subPath]
   */
  async function readText(mediaId, subPath = '') {
    const root = resolveContainedRoot(mediaId)
    if (!root) throw new ProductsError('draft-media-not-found', 'draft media not found')
    const cleaned = normalizeSubPath(subPath)
    if (cleaned === null) throw new ProductsError('path-denied', 'invalid sub path')
    let targetPath
    if (root.isDirectory) {
      if (!cleaned) throw new ProductsError('path-not-dir', 'folders cannot be opened as text')
      targetPath = resolveContainedChild(root.canonicalTarget, cleaned)
    } else {
      if (cleaned) throw new ProductsError('path-not-dir', 'file entries have no sub directories')
      targetPath = root.canonicalTarget
    }
    const realTarget = await realpath(targetPath)
    if (realTarget !== root.canonicalTarget && !realTarget.startsWith(root.canonicalTarget + sep)) {
      throw new ProductsError('path-denied', 'sub path escapes draft directory')
    }
    const info = await stat(realTarget)
    if (!info.isFile()) throw new ProductsError('path-not-dir', 'target is not a regular file')
    const displayName = cleaned ? basename(cleaned) : basename(realTarget)
    if (!isTextPreviewExt(displayName)) {
      throw new ProductsError('path-unsupported', 'only supported plain text and markdown files can be previewed')
    }
    if (Number(info.size) > TEXT_FILE_MAX_BYTES) {
      throw new ProductsError('file-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    const bytes = await readFile(realTarget)
    if (bytes.length > TEXT_FILE_MAX_BYTES) {
      throw new ProductsError('file-too-large', `text file exceeds ${TEXT_FILE_MAX_BYTES} bytes`)
    }
    if (bytes.includes(0)) {
      throw new ProductsError('file-not-text', 'binary file cannot be previewed as text')
    }
    let content
    try {
      content = utf8FatalDecoder.decode(bytes)
    } catch {
      throw new ProductsError('file-not-text', 'file is not valid UTF-8 text')
    }
    return {
      content,
      name: displayName,
      size: bytes.length,
      ext: extOf(displayName),
      mtime: new Date(Number(info.mtimeMs) || 0).toISOString(),
    }
  }

  return { register, resolvePreview, listEntries, readText, size: () => entries.size }
}
