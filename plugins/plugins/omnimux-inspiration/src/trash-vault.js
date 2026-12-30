/**
 * Hub AssetTrash seam adapter for omnimux-inspiration.
 *
 * Stages ONLY managed cache files inside `paths.mediaDir` before deletion.
 * When the Hub `assetTrash` seam is mounted, items go to OmniMux local Trash
 * instead of duplicating into the OS system Trash.
 */
import * as fsp from 'node:fs/promises'
import { dirname, extname, join, posix, relative, resolve, sep } from 'node:path'

const PREVIEW_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'])

async function resolveContainedFile(candidate, mediaDir) {
  if (typeof candidate !== 'string' || !candidate.trim() || !mediaDir) return null
  const absRoot = resolve(mediaDir)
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
    if (err?.code !== 'ENOENT') console.debug('[omnimux-inspiration] resolveContainedFile skipped:', err?.message || err)
    return null
  }
}

/**
 * Collect managed local media files under `paths.mediaDir` for one inspiration record.
 * @param {Record<string, any>} item
 * @param {{ mediaDir: string }} paths
 */
async function collectManagedFiles(item, paths) {
  const mediaDir = paths?.mediaDir
  const candidates = []
  if (item?.local_paths && typeof item.local_paths === 'object') {
    for (const [key, value] of Object.entries(item.local_paths)) {
      if (typeof value === 'string' && value.trim()) {
        candidates.push({ key, value })
      } else if (Array.isArray(value)) {
        for (const sub of value) {
          if (typeof sub === 'string' && sub.trim()) candidates.push({ key, value: sub })
        }
      }
    }
  }
  const seenRel = new Set()
  const stagedFiles = []
  const managedPaths = []
  let previewSourcePath

  for (const { key, value } of candidates) {
    const contained = await resolveContainedFile(value, mediaDir)
    if (!contained) continue
    if (!seenRel.has(contained.relPath)) {
      seenRel.add(contained.relPath)
      stagedFiles.push({ sourcePath: contained.realPath, relPath: contained.relPath })
      managedPaths.push(contained.realPath)
    }
    if (PREVIEW_EXTS.has(extname(contained.realPath).toLowerCase())) {
      if (!previewSourcePath || key.toLowerCase().includes('cover')) {
        previewSourcePath = contained.realPath
      }
    }
  }
  return { stagedFiles, managedPaths, previewSourcePath }
}

/**
 * Stage one inspiration record and its managed media files into Hub Trash.
 * Fails closed when `assetTrash.moveToTrash` throws.
 * @param {{
 *   assetTrash?: { moveToTrash?: Function } | null,
 *   item: Record<string, any>,
 *   paths: { mediaDir: string },
 * }} input
 */
export async function moveInspirationToTrash({ assetTrash, item, paths }) {
  if (!item || !assetTrash || typeof assetTrash.moveToTrash !== 'function') {
    return { trashedId: null, managedPaths: [] }
  }
  const { stagedFiles, managedPaths, previewSourcePath } = await collectManagedFiles(item, paths)
  const moved = await assetTrash.moveToTrash({
    kind: 'inspiration',
    sourcePlugin: 'omnimux-inspiration',
    originalId: String(item.id || ''),
    title: typeof item.title === 'string' && item.title.trim() ? item.title : String(item.id || '未命名灵感'),
    subtitle: typeof item.source_platform === 'string' ? item.source_platform : (typeof item.category === 'string' ? item.category : ''),
    category: typeof item.type === 'string' ? item.type : 'video',
    ...(stagedFiles.length > 0 ? { trustedRoot: paths.mediaDir, stagedFiles } : {}),
    ...(previewSourcePath ? { trustedRoot: paths.mediaDir, previewSourcePath } : {}),
    payload: {
      record: item,
      managedRelPaths: stagedFiles.map((f) => f.relPath),
    },
  })
  return { trashedId: moved?.item?.id ?? null, managedPaths }
}

/**
 * Safely remove managed media copies inside `mediaDir` after staging to Hub Trash.
 * @param {string[]} managedPaths
 * @param {string} mediaDir
 */
export async function unlinkManagedInspirationFiles(managedPaths, mediaDir) {
  if (!Array.isArray(managedPaths) || !mediaDir) return
  for (const filePath of managedPaths) {
    const contained = await resolveContainedFile(filePath, mediaDir)
    if (!contained) continue
    try {
      await fsp.unlink(contained.realPath)
    } catch (err) {
      if (err?.code !== 'ENOENT') console.debug('[omnimux-inspiration] managed media unlink skipped:', err?.message || err)
    }
  }
}

/**
 * Register the `inspiration` restorer on the Hub `assetTrash` seam.
 * @param {{
 *   assetTrash: { registerRestorer?: Function },
 *   store: ReturnType<import('./local-store.js').createLocalStore>,
 *   paths: { mediaDir: string },
 * }} deps
 */
export function registerInspirationTrashRestorer({ assetTrash, store, paths }) {
  if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return () => {}
  return assetTrash.registerRestorer('inspiration', {
    async restore(record, ctx) {
      const raw = record?.payload?.record
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) {
        throw new Error('灵感垃圾箱数据损坏，无法还原')
      }
      const mediaDir = paths?.mediaDir
      const relPaths = Array.isArray(record?.payload?.managedRelPaths) ? record.payload.managedRelPaths : []
      if (ctx?.stagedDir && mediaDir && relPaths.length > 0) {
        const filesRoot = join(ctx.stagedDir, 'files')
        const filesRootAbs = resolve(filesRoot)
        await fsp.mkdir(mediaDir, { recursive: true, mode: 0o700 })
        const mediaRootReal = await fsp.realpath(mediaDir)
        for (const rawRel of relPaths) {
          if (typeof rawRel !== 'string' || !rawRel.trim()) continue
          const safeRel = posix.normalize(rawRel.replace(/\\/g, '/').replace(/^\/+/, ''))
          if (!safeRel || safeRel === '.' || safeRel.startsWith('..')) continue
          const srcPath = resolve(filesRootAbs, safeRel)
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
            throw new Error('restore destination escapes managed media directory')
          }
          try {
            const dstStat = await fsp.lstat(dstPath)
            if (dstStat.isSymbolicLink()) {
              throw new Error('refusing to overwrite symlink in managed media directory')
            }
          } catch (err) {
            if (err?.message === 'refusing to overwrite symlink in managed media directory') throw err
            if (err?.code !== 'ENOENT') throw err
          }
          await fsp.copyFile(srcPath, dstPath)
        }
      }
      const restored = store.restoreItem(raw)
      return { id: restored.id }
    },
  })
}
