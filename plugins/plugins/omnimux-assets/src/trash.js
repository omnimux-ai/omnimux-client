/**
 * AssetTrash seam adapter for omnimux-assets.
 *
 * Stages managed vault directories (`$DSH_HOME/omnimux/assets/data/files/<id>/`)
 * into the Hub `assetTrash` service before deleting records, and restores them
 * safely without touching user originals outside the managed vault.
 */
import * as fsp from 'node:fs/promises'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { AssetsError } from './mappings.js'

const PREVIEW_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'])

async function pathExists(target) {
  try {
    await fsp.lstat(target)
    return true
  } catch {
    return false
  }
}

async function copyTreeSafe(srcDir, dstDir, srcRootReal, dstRootReal) {
  const absDst = resolve(dstDir)
  if (absDst !== dstRootReal && !absDst.startsWith(dstRootReal + sep)) {
    throw new AssetsError('path-denied', 'restore destination escapes managed vault')
  }
  await fsp.mkdir(absDst, { recursive: true, mode: 0o700 })
  const entries = await fsp.readdir(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    const srcEntry = join(srcDir, entry.name)
    const dstEntry = join(absDst, entry.name)
    const st = await fsp.lstat(srcEntry)
    if (st.isSymbolicLink()) continue
    const realEntry = await fsp.realpath(srcEntry)
    if (realEntry !== srcRootReal && !realEntry.startsWith(srcRootReal + sep)) continue
    if (st.isDirectory()) {
      await copyTreeSafe(srcEntry, dstEntry, srcRootReal, dstRootReal)
    } else if (st.isFile()) {
      const dstParent = resolve(dstEntry)
      if (!dstParent.startsWith(dstRootReal + sep)) continue
      const realParent = await fsp.realpath(dirname(dstParent))
      if (realParent !== dstRootReal && !realParent.startsWith(dstRootReal + sep)) {
        throw new AssetsError('path-denied', 'restore destination parent escapes managed vault')
      }
      try {
        const dstStat = await fsp.lstat(dstParent)
        if (dstStat.isSymbolicLink()) {
          throw new AssetsError('path-denied', 'refusing to overwrite symlink in managed vault')
        }
      } catch (err) {
        if (err instanceof AssetsError) throw err
        if (err?.code !== 'ENOENT') throw err
      }
      await fsp.copyFile(srcEntry, dstParent)
    }
  }
}

async function findPreviewSourcePath(raw, filesDir) {
  const files = Array.isArray(raw?.files) ? raw.files : []
  const coverId = raw?.cover_file_id
  const ordered = coverId
    ? [...files.filter((f) => f?.id === coverId), ...files.filter((f) => f?.id !== coverId)]
    : files
  const rootAbs = resolve(filesDir)
  const rootReal = await fsp.realpath(rootAbs).catch(() => rootAbs)
  for (const file of ordered) {
    const rel = typeof file?.relative_path === 'string' ? file.relative_path.trim() : ''
    let candidate = ''
    if (rel && !rel.startsWith('/') && !rel.includes('..')) {
      candidate = resolve(rootAbs, '..', '..', rel)
      if (!candidate.startsWith(rootAbs + sep) && !candidate.startsWith(rootReal + sep)) {
        candidate = resolve(rootAbs, raw.id, rel)
      }
    } else if (typeof file?.real_path === 'string') {
      candidate = resolve(file.real_path)
    }
    if (!candidate || (!candidate.startsWith(rootAbs + sep) && !candidate.startsWith(rootReal + sep))) continue
    if (!PREVIEW_EXTS.has(extname(candidate).toLowerCase())) continue
    try {
      const st = await fsp.lstat(candidate)
      if (st.isFile() && !st.isSymbolicLink()) return candidate
    } catch (err) {
      if (err?.code !== 'ENOENT') console.debug('[omnimux-assets] preview probe skipped:', err?.message || err)
    }
  }
  return undefined
}

/**
 * Move a local asset record and its managed vault files into Hub Trash.
 * Fails closed when `assetTrash.moveToTrash` throws.
 * @param {{
 *   assetTrash?: { moveToTrash?: Function } | null,
 *   library: ReturnType<import('./library.js').createLibraryStore>,
 *   paths: { filesDir: string },
 *   id: string,
 * }} input
 */
export async function moveLocalAssetToTrash({ assetTrash, library, paths, id }) {
  const raw = library.getRaw(id)
  if (!raw) throw new AssetsError('asset-not-found', `no asset ${id}`)
  if (!assetTrash || typeof assetTrash.moveToTrash !== 'function') {
    return { raw, trashedId: null }
  }
  const filesDir = paths?.filesDir || library?.paths?.filesDir
  const managedDir = filesDir ? join(filesDir, raw.id) : ''
  const hasManagedDir = managedDir ? await pathExists(managedDir) : false
  const previewSourcePath = filesDir ? await findPreviewSourcePath(raw, filesDir) : undefined
  const moved = await assetTrash.moveToTrash({
    kind: 'local_asset',
    sourcePlugin: 'omnimux-assets',
    originalId: raw.id,
    title: raw.name || raw.handle || raw.id,
    subtitle: typeof raw.description === 'string' ? raw.description.slice(0, 120) : '',
    category: raw.type || 'custom',
    ...(filesDir && hasManagedDir ? { trustedRoot: filesDir, stagedSourceDir: managedDir } : {}),
    ...(filesDir && previewSourcePath ? { trustedRoot: filesDir, previewSourcePath } : {}),
    payload: { record: raw },
  })
  return { raw, trashedId: moved?.item?.id ?? null }
}

/**
 * Register the `local_asset` restorer on the Hub `assetTrash` seam.
 * @param {{
 *   assetTrash: { registerRestorer?: Function },
 *   library: ReturnType<import('./library.js').createLibraryStore>,
 *   paths: { filesDir: string },
 *   onRestored?: (asset: any) => void,
 * }} deps
 */
export function registerAssetsTrashRestorer({ assetTrash, library, paths, onRestored }) {
  if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return () => {}
  return assetTrash.registerRestorer('local_asset', {
    async restore(record, ctx) {
      const raw = record?.payload?.record
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^ast_[A-Za-z0-9_-]+$/.test(raw.id)) {
        throw new AssetsError('trash-corrupt', '本地资产垃圾箱数据损坏，无法还原')
      }
      const filesDir = paths?.filesDir || library?.paths?.filesDir
      if (ctx?.stagedDir && filesDir) {
        const stagedSub = join(ctx.stagedDir, 'dir')
        if (await pathExists(stagedSub)) {
          await fsp.mkdir(filesDir, { recursive: true, mode: 0o700 })
          const srcRootReal = await fsp.realpath(stagedSub)
          const dstRootReal = await fsp.realpath(filesDir)
          const targetDir = resolve(dstRootReal, raw.id)
          if (!targetDir.startsWith(dstRootReal + sep)) {
            throw new AssetsError('path-denied', 'restore target escapes managed vault')
          }
          await copyTreeSafe(srcRootReal, targetDir, srcRootReal, dstRootReal)
        }
      }
      const restored = library.restoreRecord(raw)
      onRestored?.(restored)
      return { id: restored.id }
    },
  })
}
