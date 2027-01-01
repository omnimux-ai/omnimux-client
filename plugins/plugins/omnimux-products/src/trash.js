/**
 * AssetTrash seam adapter for omnimux-products.
 *
 * Stages ONLY managed media copies inside `paths.mediaDir` before deletion.
 * External user originals outside `paths.mediaDir` are never copied, moved, or unlinked.
 */
import * as fsp from 'node:fs/promises'
import { dirname, extname, join, posix, relative, resolve, sep } from 'node:path'
import { ProductsError } from './errors.js'
import { cleanupRemovedManagedMedia } from './local-media-ingest.js'

const PREVIEW_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'])

async function resolveContainedFile(candidate, rootDir) {
  if (typeof candidate !== 'string' || !candidate.trim() || !rootDir) return null
  const absRoot = resolve(rootDir)
  const absCandidate = resolve(candidate)
  try {
    const rootReal = await fsp.realpath(absRoot)
    const lexicalOk = absCandidate.startsWith(absRoot + sep) || absCandidate.startsWith(rootReal + sep)
    if (!lexicalOk) return null
    const st = await fsp.lstat(absCandidate)
    if (st.isSymbolicLink() || !st.isFile()) return null
    const fileReal = await fsp.realpath(absCandidate)
    if (!fileReal.startsWith(rootReal + sep)) return null
    const relPath = relative(rootReal, fileReal).split(sep).join('/')
    if (!relPath || relPath.startsWith('..')) return null
    return { realPath: fileReal, relPath }
  } catch (err) {
    if (err?.code !== 'ENOENT') console.debug('[omnimux-products] resolveContainedFile skipped:', err?.message || err)
    return null
  }
}

/**
 * Archive a product and its managed copies before removing live records.
 * Products with topic data require a confirmed Hub Trash snapshot.
 * @param {{
 *   assetTrash?: { moveToTrash?: Function } | null,
 *   library: ReturnType<import('./library.js').createLibraryStore>,
 *   paths: { mediaDir: string },
 *   id: string,
 * }} input
 */
export async function moveProductToTrash({ assetTrash, library, paths, id }) {
  const product = library.getRaw(id)
  if (!product) throw new ProductsError('product-not-found', 'product not found')
  const { mediaDir, trustedRoot } = paths ?? {}
  return library.topics.archive(product.id, {
    stage(topicSnapshot) {
      const raw = library.getRaw(product.id)
      return stageProductSnapshot({ assetTrash, raw, mediaDir, topicSnapshot })
    },
    removeProduct: () => library.remove(product.id),
    async discardStaged({ trashedId }) {
      if (trashedId) await assetTrash.purge(trashedId)
    },
    afterRemove: ({ raw }) => cleanupRemovedManagedMedia(raw.media, { mediaDir, trustedRoot }),
  })
}

async function stageProductSnapshot({ assetTrash, raw, mediaDir, topicSnapshot }) {
  if (!assetTrash || typeof assetTrash.moveToTrash !== 'function') {
    if (topicSnapshot) throw new ProductsError('trash-unavailable', 'cannot remove product topics without Trash')
    return { raw, trashedId: null }
  }
  const stagedFiles = []
  /** @type {Record<string, string>} */
  const managedFilesMap = {}
  let previewSourcePath
  const seenRel = new Set()

  const mediaList = Array.isArray(raw.media) ? raw.media : []
  for (const entry of mediaList) {
    if (!entry || entry.source === 'asset-ref' || typeof entry.real_path !== 'string') continue
    const contained = await resolveContainedFile(entry.real_path, mediaDir)
    if (!contained) continue
    managedFilesMap[entry.id] = contained.relPath
    if (!seenRel.has(contained.relPath)) {
      seenRel.add(contained.relPath)
      stagedFiles.push({ sourcePath: contained.realPath, relPath: contained.relPath })
    }
    if (PREVIEW_EXTS.has(extname(contained.realPath).toLowerCase())) {
      if (!previewSourcePath || entry.id === raw.cover_media_id) {
        previewSourcePath = contained.realPath
      }
    }
  }

  const moved = await assetTrash.moveToTrash({
    kind: 'product',
    sourcePlugin: 'omnimux-products',
    originalId: raw.id,
    title: raw.name || raw.handle || raw.id,
    subtitle: raw.brand || (typeof raw.selling_points === 'string' ? raw.selling_points.slice(0, 80) : ''),
    category: raw.kind || 'physical',
    ...(stagedFiles.length > 0 ? { trustedRoot: mediaDir, stagedFiles } : {}),
    ...(previewSourcePath ? { trustedRoot: mediaDir, previewSourcePath } : {}),
    payload: { record: raw, managedFilesMap, ...(topicSnapshot ? { topicSnapshot } : {}) },
  })
  const trashedId = moved?.item?.id
  if (!trashedId) throw new ProductsError('trash-unavailable', 'Trash did not confirm the product snapshot')
  return { raw, trashedId }
}

/**
 * Register the `product` restorer on the Hub `assetTrash` seam.
 * @param {{
 *   assetTrash: { registerRestorer?: Function },
 *   library: ReturnType<import('./library.js').createLibraryStore>,
 *   paths: { mediaDir: string },
 * }} deps
 */
export function registerProductsTrashRestorer({ assetTrash, library, paths }) {
  if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return () => {}
  return assetTrash.registerRestorer('product', {
    async restore(record, ctx) {
      const raw = record?.payload?.record
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^prd_[A-Za-z0-9_-]+$/.test(raw.id)
        || (record.originalId && record.originalId !== raw.id)) {
        throw new ProductsError('trash-corrupt', '产品垃圾箱数据损坏，无法还原')
      }
      return library.topics.restore(raw.id, record.payload.topicSnapshot, async () => {
        if (library.getRaw(raw.id)?.id !== raw.id) {
          await restoreProductMedia(record.payload.managedFilesMap, ctx?.stagedDir, paths?.mediaDir)
        }
        const restored = library.restoreRecord(raw)
        return { id: restored.id }
      })
    },
  })
}

async function restoreProductMedia(rawMap, stagedDir, mediaDir) {
  if (!stagedDir || !mediaDir) return
  const managedFilesMap = rawMap && typeof rawMap === 'object' ? rawMap : {}
  const filesRoot = join(stagedDir, 'files')
  await fsp.mkdir(mediaDir, { recursive: true, mode: 0o700 })
  const mediaRootReal = await fsp.realpath(mediaDir)
  for (const rawRel of new Set(Object.values(managedFilesMap))) {
    if (typeof rawRel !== 'string' || !rawRel.trim()) continue
    const safeRel = posix.normalize(rawRel.replace(/\\/g, '/').replace(/^\/+/, ''))
    if (!safeRel || safeRel === '.' || safeRel.startsWith('..')) continue
    const srcPath = resolve(filesRoot, safeRel)
    const filesRootAbs = resolve(filesRoot)
    if (!srcPath.startsWith(filesRootAbs + sep)) continue
    let st
    try {
      st = await fsp.lstat(srcPath)
    } catch {
      continue
    }
    if (st.isSymbolicLink() || !st.isFile()) continue
    const dstPath = resolve(mediaRootReal, safeRel)
    if (!dstPath.startsWith(mediaRootReal + sep)) continue
    await fsp.mkdir(dirname(dstPath), { recursive: true, mode: 0o700 })
    const realDstDir = await fsp.realpath(dirname(dstPath))
    if (realDstDir !== mediaRootReal && !realDstDir.startsWith(mediaRootReal + sep)) {
      throw new ProductsError('path-denied', 'restore destination escapes managed media directory')
    }
    try {
      const dstStat = await fsp.lstat(dstPath)
      if (dstStat.isSymbolicLink()) {
        throw new ProductsError('path-denied', 'refusing to overwrite symlink in managed media directory')
      }
    } catch (err) {
      if (err instanceof ProductsError) throw err
      if (err?.code !== 'ENOENT') throw err
    }
    await fsp.copyFile(srcPath, dstPath)
  }
}
