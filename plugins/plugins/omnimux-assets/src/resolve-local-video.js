import { lstatSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'

const DARWIN_OS_ROOT_SYMLINKS = new Map([
  ['/var', '/private/var'],
  ['/tmp', '/private/tmp'],
])

function isOutside(rel) {
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
}

function inspectRootSegments(configuredRoot) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    const st = lstatSync(current)
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        try {
          if (realpathSync(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue
        } catch (error) {
          console.warn('[omnimux-assets] os root alias check failed:', error?.code ?? 'unknown')
          return { ok: false, reason: 'symlink' }
        }
      }
      return { ok: false, reason: 'symlink' }
    }
    if (!st.isDirectory()) return { ok: false, reason: 'not-directory' }
  }
  return { ok: true }
}

function inspectUnavailableRoot(configuredRoot, rootErrorCode) {
  const { root } = parsePath(configuredRoot)
  const parts = configuredRoot.slice(root.length).split(sep).filter(Boolean)
  let current = root
  let existingPrefix = root
  let canonicalPrefix = root
  let stopIndex = parts.length
  let stopKind = rootErrorCode === 'ENOENT' ? 'missing' : 'unavailable'
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    let st
    try {
      st = lstatSync(current)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (code === 'ENOENT') {
        stopIndex = i
        stopKind = 'missing'
        break
      }
      if (code === 'EACCES' || code === 'EPERM' || code === 'ENOTDIR') {
        stopIndex = i
        stopKind = 'unavailable'
        break
      }
      return { ok: false, reason: 'unavailable' }
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && current !== configuredRoot && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        try {
          const target = realpathSync(current)
          if (target === DARWIN_OS_ROOT_SYMLINKS.get(current)) {
            existingPrefix = current
            canonicalPrefix = target
            continue
          }
        } catch (error) {
          console.warn('[omnimux-assets] os root alias check failed:', error?.code ?? 'unknown')
          return { ok: false, reason: 'symlink' }
        }
      }
      return { ok: false, reason: 'symlink' }
    }
    if (!st.isDirectory()) {
      stopIndex = i
      stopKind = 'not-directory'
      break
    }
    existingPrefix = current
    canonicalPrefix = join(canonicalPrefix, parts[i])
  }
  let realExisting = canonicalPrefix
  try {
    realExisting = realpathSync(existingPrefix)
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'EACCES' && code !== 'EPERM') {
      return { ok: false, reason: 'unavailable' }
    }
  }
  const canonicalRoot = stopIndex < parts.length
    ? join(realExisting, ...parts.slice(stopIndex))
    : realExisting
  return { ok: true, kind: stopKind, canonicalRoot }
}

const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm', '.mov'])
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

function videoExtOf(name) {
  const base = basename(String(name || '')).toLowerCase()
  const dot = base.lastIndexOf('.')
  if (dot === -1) return ''
  const ext = base.slice(dot)
  return VIDEO_EXTS.has(ext) ? ext : ''
}

function isStrictlyInside(root, target) {
  const rel = relative(root, target)
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
}

const ASSET_CITE_TYPE_MAP = Object.freeze({
  角色: 'character',
  场景: 'scene',
  道具: 'prop',
  特效素材: 'material',
  素材: 'material',
  风格: 'style',
  风格包: 'style',
  声音: 'audio',
  服饰: 'costume',
  姿势: 'pose',
  配饰: 'accessory',
  家具: 'furniture',
  动物: 'animal',
  灯光: 'lighting',
  提示词: 'knowledge',
  知识包: 'knowledge',
  未分类: 'custom',
  自定义: 'custom',
})
const ARTIFACT_PREFIX = 'artifact:'
const ARTIFACT_ID_RE = /^art_[A-Za-z0-9_-]{1,128}$/

function parseAssetRef(rawRef, dynamicCategories = []) {
  if (typeof rawRef !== 'string') {
    return { ok: false, reason: 'invalid-ref', message: 'asset virtual reference must be a string' }
  }
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return { ok: false, reason: 'invalid-ref', message: 'asset virtual reference is required' }
  }
  let body = trimmed
  let expectedType = null
  if (body.startsWith('asset:')) {
    body = body.slice('asset:'.length)
  } else if (body.startsWith('@materials/assets/')) {
    body = body.slice('@materials/assets/'.length)
  } else if (body.startsWith('@assets/')) {
    body = body.slice('@assets/'.length)
  } else if (body.startsWith('@asset/')) {
    body = body.slice('@asset/'.length)
  } else if (body.startsWith('@')) {
    let matchedCite = false
    for (const [label, assetType] of Object.entries(ASSET_CITE_TYPE_MAP)) {
      const prefix = `@${label}/`
      if (body.startsWith(prefix)) {
        body = body.slice(prefix.length)
        expectedType = assetType
        matchedCite = true
        break
      }
    }
    if (!matchedCite && Array.isArray(dynamicCategories)) {
      for (const cat of dynamicCategories) {
        const label = typeof cat?.name === 'string' && cat.name.trim()
          ? cat.name.trim()
          : (typeof cat?.zh === 'string' ? cat.zh.trim() : '')
        if (!label || !cat?.id) continue
        const prefix = `@${label}/`
        if (body.startsWith(prefix)) {
          body = body.slice(prefix.length)
          expectedType = cat.id
          matchedCite = true
          break
        }
      }
    }
    if (!matchedCite) {
      return { ok: false, reason: 'invalid-ref', message: `invalid asset virtual reference: ${rawRef}` }
    }
  }
  if (body.startsWith('imported/')) {
    body = body.slice('imported/'.length)
  }
  if (!body || body.startsWith('/') || body.includes('\\') || body.includes(':') || CONTROL_CHAR_RE.test(body)) {
    return { ok: false, reason: 'invalid-ref', message: `invalid asset virtual reference: ${rawRef}` }
  }
  const segments = body.split('/')
  if (segments.length > 2 || segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, reason: 'invalid-ref', message: `unsupported asset virtual reference shape: ${rawRef}` }
  }
  return {
    ok: true,
    idOrHandle: segments[0],
    requestedName: segments.length === 2 ? segments[1] : '',
    expectedType,
  }
}

function pickVideoFile(files, requestedName) {
  if (!Array.isArray(files) || files.length === 0) return null
  if (requestedName) {
    return files.find((file) => {
      if (!file || typeof file.real_path !== 'string') return false
      const matchedName = file.original_name === requestedName || basename(file.real_path) === requestedName
      if (!matchedName) return false
      return file.kind === 'video' || Boolean(videoExtOf(file.real_path)) || Boolean(videoExtOf(file.original_name))
    }) || null
  }
  return files.find((file) => (
    file
    && typeof file.real_path === 'string'
    && (file.kind === 'video' || Boolean(videoExtOf(file.real_path)) || Boolean(videoExtOf(file.original_name)))
  )) || null
}

function verifyAssetVideoFile(file, paths) {
  const filePath = typeof file?.real_path === 'string' ? file.real_path.trim() : ''
  if (!isAbsolute(filePath)) {
    return { ok: false, reason: 'path-denied', message: 'asset local video path must be absolute' }
  }
  if (!videoExtOf(filePath)) {
    return { ok: false, reason: 'no-local-video', message: `asset file is not a supported local video format: ${basename(filePath)}` }
  }

  let fileStat
  try {
    fileStat = lstatSync(filePath)
  } catch (error) {
    return {
      ok: false,
      reason: 'path-denied',
      message: `asset video file unavailable: ${error?.code ?? 'unknown'}`,
    }
  }
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    return { ok: false, reason: 'path-denied', message: 'symlinked or non-regular asset video file is not allowed' }
  }

  let realTarget
  try {
    realTarget = realpathSync(filePath)
  } catch (error) {
    return {
      ok: false,
      reason: 'path-denied',
      message: `asset video realpath failed: ${error?.code ?? 'unknown'}`,
    }
  }

  const relPath = typeof file.relative_path === 'string' ? file.relative_path.trim() : ''
  if (relPath && typeof paths?.dir === 'string' && paths.dir.trim()) {
    if (relPath.startsWith('/') || relPath.includes('\\') || relPath.includes(':') || CONTROL_CHAR_RE.test(relPath)) {
      return { ok: false, reason: 'path-denied', message: 'invalid relative path on asset video file' }
    }
    const relParts = relPath.split('/')
    if (relParts.some((seg) => !seg || seg === '.' || seg === '..')) {
      return { ok: false, reason: 'path-denied', message: 'asset relative path attempts directory traversal' }
    }
    try {
      const realVault = realpathSync(paths.dir)
      let current = realVault
      for (let i = 0; i < relParts.length; i += 1) {
        current = join(current, relParts[i])
        const st = lstatSync(current)
        if (st.isSymbolicLink()) {
          return { ok: false, reason: 'path-denied', message: 'symlinked asset vault segment is not allowed' }
        }
        if (i === relParts.length - 1 && !st.isFile()) {
          return { ok: false, reason: 'path-denied', message: 'asset vault target is not a regular file' }
        }
      }
      if (!isStrictlyInside(realVault, realTarget) || realTarget !== realpathSync(current)) {
        return { ok: false, reason: 'path-denied', message: 'asset video escapes managed assets vault' }
      }
    } catch (error) {
      return {
        ok: false,
        reason: 'path-denied',
        message: `asset vault verification failed: ${error?.code ?? 'unknown'}`,
      }
    }
  }

  return { ok: true, path: realTarget }
}

export function verifyContainedVaultFile(candidate, vaultDir) {
  if (typeof candidate !== 'string' || !candidate.trim() || CONTROL_CHAR_RE.test(candidate) || !isAbsolute(candidate)) {
    return { ok: false, reason: 'path-denied', message: 'asset media path must be an absolute path' }
  }
  if (typeof vaultDir !== 'string' || !vaultDir.trim()) {
    return { ok: false, reason: 'not-managed', message: 'asset vault directory is not configured' }
  }
  const configuredRoot = resolve(vaultDir)
  const normalizedCandidate = resolve(candidate)
  let realVault
  try {
    realVault = realpathSync(configuredRoot)
  } catch (error) {
    const errorCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    const inspected = inspectUnavailableRoot(configuredRoot, errorCode)
    if (!inspected.ok) {
      if (inspected.reason === 'symlink') {
        return { ok: false, reason: 'path-denied', message: 'symlinked asset vault root is not allowed' }
      }
      console.warn('[omnimux-assets] vault directory unavailable:', errorCode ?? 'unknown')
      return { ok: false, reason: 'path-denied', message: 'asset vault directory unavailable' }
    }
    let relUnavailable = relative(configuredRoot, normalizedCandidate)
    if (isOutside(relUnavailable)) {
      relUnavailable = relative(inspected.canonicalRoot, normalizedCandidate)
    }
    if (isOutside(relUnavailable)) {
      return { ok: false, reason: 'not-managed', message: 'asset media path is outside managed asset vault' }
    }
    if (inspected.kind === 'missing') {
      const missingParts = relUnavailable.split(sep).filter(Boolean)
      if (missingParts.length === 0) {
        return { ok: false, reason: 'path-denied', message: 'asset media path must point to a file' }
      }
      return { ok: false, reason: 'no-local-media', message: 'asset media file was not found' }
    }
    console.warn('[omnimux-assets] vault directory unavailable:', errorCode ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'asset vault directory unavailable' }
  }
  let rel = relative(configuredRoot, normalizedCandidate)
  if (isOutside(rel)) {
    rel = relative(realVault, normalizedCandidate)
  }
  if (isOutside(rel)) {
    return { ok: false, reason: 'not-managed', message: 'asset media path is outside managed asset vault' }
  }
  const parts = rel.split(sep).filter(Boolean)
  let current = realVault
  try {
    const rootCheck = inspectRootSegments(configuredRoot)
    if (!rootCheck.ok) {
      if (rootCheck.reason === 'not-directory') {
        return { ok: false, reason: 'path-denied', message: 'asset vault directory unavailable' }
      }
      return { ok: false, reason: 'path-denied', message: 'symlinked asset vault root is not allowed' }
    }
    if (parts.length === 0) {
      return { ok: false, reason: 'path-denied', message: 'asset media path must point to a file' }
    }
    for (let i = 0; i < parts.length; i += 1) {
      current = join(current, parts[i])
      const st = lstatSync(current)
      if (st.isSymbolicLink()) {
        return { ok: false, reason: 'path-denied', message: 'symlinked asset vault path is not allowed' }
      }
      if (i < parts.length - 1 && !st.isDirectory()) {
        return { ok: false, reason: 'path-denied', message: 'asset vault ancestor is not a directory' }
      }
      if (i === parts.length - 1 && (!st.isFile() || st.size <= 0)) {
        return { ok: false, reason: 'path-denied', message: 'asset vault path is not a readable regular file' }
      }
    }
    const realTarget = realpathSync(current)
    if (!isStrictlyInside(realVault, realTarget)) {
      return { ok: false, reason: 'path-denied', message: 'resolved asset path escapes managed asset vault' }
    }
    return { ok: true, path: realTarget }
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { ok: false, reason: 'no-local-media', message: 'asset media file was not found' }
    }
    console.warn('[omnimux-assets] vault path verification failed:', error?.code ?? 'unknown')
    return { ok: false, reason: 'path-denied', message: 'asset vault path verification failed' }
  }
}

/**
 * Resolve an `@asset/...`, `@assets/...` virtual reference or a registered absolute
 * vault file path to a canonical `{ libraryAssetId, fileId, displayName }` handle identity.
 *
 * @param {{ library: { getView: Function, list: Function, resolveEntryPath: Function }, paths?: { dir?: string } }} deps
 * @param {string} rawRefOrPath
 */
export function resolveAssetManagedMedia({ library, artifacts, paths }, rawRefOrPath) {
  if (typeof rawRefOrPath !== 'string' || !rawRefOrPath.trim() || CONTROL_CHAR_RE.test(rawRefOrPath)) {
    return { ok: false, reason: 'invalid-ref', message: 'asset media reference is required' }
  }
  const raw = rawRefOrPath.trim()
  const MEDIA_EXT_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|flv|mp3|m4a|aac|wav|flac|ogg|opus|aiff|png|jpe?g|webp|gif|avif|bmp|heic|tiff)$/i
  const isMediaFile = (file) => (
    file
    && !file.isDirectory
    && typeof file.real_path === 'string'
    && (['video', 'audio', 'image'].includes(file.kind) || MEDIA_EXT_RE.test(file.real_path) || MEDIA_EXT_RE.test(file.original_name || ''))
    && !/\.(?:svgz?|html?)$/i.test(file.real_path)
    && !/\.(?:svgz?|html?)$/i.test(file.original_name || '')
  )

  if (raw.startsWith('@') || raw.startsWith('asset:')) {
    const dynamicCategories = typeof library?.listCategories === 'function' ? library.listCategories() : []
    const parsed = parseAssetRef(raw, dynamicCategories)
    if (!parsed.ok) return parsed

    if (!parsed.requestedName && ARTIFACT_ID_RE.test(parsed.idOrHandle) && typeof artifacts?.get === 'function') {
      const art = artifacts.get(parsed.idOrHandle)
      if (art && typeof art.content_ref === 'string' && art.content_ref) {
        if (typeof paths?.dir !== 'string' || !paths.dir.trim() || typeof paths?.artifactsDir !== 'string' || !paths.artifactsDir.trim()) {
          return { ok: false, reason: 'path-denied', message: 'asset vault directory is not configured' }
        }
        const candidateArt = join(paths.dir, ...art.content_ref.split('/'))
        const verifiedArt = verifyContainedVaultFile(candidateArt, paths.artifactsDir)
        if (!verifiedArt.ok) {
          if (verifiedArt.reason === 'not-managed') {
            return { ok: false, reason: 'path-denied', message: verifiedArt.message }
          }
          return verifiedArt
        }
        if (/\.(?:svgz?|html?)$/i.test(verifiedArt.path) || !MEDIA_EXT_RE.test(verifiedArt.path)) {
          return { ok: false, reason: 'unsupported-media', message: 'artifact file is not supported media' }
        }
        return {
          ok: true,
          libraryAssetId: `${ARTIFACT_PREFIX}${art.id}`,
          fileId: 'content',
          path: verifiedArt.path,
          displayName: String(art.title || basename(verifiedArt.path)),
        }
      }
    }

    let asset = library.getView(parsed.idOrHandle)
    if (!asset && !parsed.requestedName) {
      const extMatch = MEDIA_EXT_RE.exec(parsed.idOrHandle)
      if (extMatch) {
        asset = library.getView(parsed.idOrHandle.slice(0, -extMatch[0].length))
      }
    }
    if (!asset && parsed.expectedType && typeof library.list === 'function') {
      const list = library.list()
      if (Array.isArray(list)) {
        asset = list.find((row) => row && row.type === parsed.expectedType && row.name === parsed.idOrHandle)
          || list.find((row) => row && row.name === parsed.idOrHandle)
          || null
      }
    }
    if (!asset) {
      return { ok: false, reason: 'not-found', message: `asset not found for virtual reference: ${raw}` }
    }
    const files = Array.isArray(asset.files) ? asset.files : []
    let file = null
    if (parsed.requestedName) {
      file = files.find((entry) => (
        isMediaFile(entry)
        && (entry.original_name === parsed.requestedName || basename(entry.real_path) === parsed.requestedName)
      )) || null
    } else {
      const cover = asset.cover_file_id ? files.find((entry) => entry?.id === asset.cover_file_id && isMediaFile(entry)) : null
      file = cover ?? files.find((entry) => isMediaFile(entry) && (entry.kind === 'video' || Boolean(videoExtOf(entry.real_path)))) ?? files.find(isMediaFile) ?? null
    }
    if (!file) {
      return { ok: false, reason: 'no-local-media', assetId: asset.id, message: `asset ${asset.id} has no supported media file` }
    }
    let resolved
    try {
      resolved = library.resolveEntryPath(asset.id, file.id)
    } catch (error) {
      console.warn('[omnimux-assets] resolveEntryPath failed:', error?.code ?? 'unknown')
      return { ok: false, reason: 'path-denied', message: 'asset media file is unavailable or denied' }
    }
    if (!resolved || resolved.isDirectory) {
      return { ok: false, reason: 'no-local-media', assetId: asset.id, message: `asset ${asset.id} entry is not a regular file` }
    }
    const verified = verifyContainedVaultFile(resolved.absolutePath, paths?.dir)
    if (!verified.ok) {
      if (verified.reason === 'not-managed') {
        return { ok: false, reason: 'path-denied', message: verified.message }
      }
      return verified
    }
    const realPath = verified.path
    return {
      ok: true,
      libraryAssetId: asset.id,
      fileId: file.id,
      path: realPath,
      displayName: String(asset.name || file.original_name || basename(file.real_path)),
    }
  }

  const verifiedTarget = verifyContainedVaultFile(raw, paths?.dir)
  if (!verifiedTarget.ok) {
    if (verifiedTarget.reason === 'path-denied') return verifiedTarget
    return { ok: false, reason: 'not-managed', message: verifiedTarget.message }
  }
  const realTarget = verifiedTarget.path

  const assets = typeof library.list === 'function' ? library.list() : []
  for (const asset of Array.isArray(assets) ? assets : []) {
    const files = Array.isArray(asset?.files) ? asset.files : []
    for (const file of files) {
      if (!isMediaFile(file)) continue
      try {
        const entry = library.resolveEntryPath(asset.id, file.id)
        if (!entry || entry.isDirectory) continue
        const verifiedEntry = verifyContainedVaultFile(entry.absolutePath, paths?.dir)
        if (verifiedEntry.ok && verifiedEntry.path === realTarget) {
          return {
            ok: true,
            libraryAssetId: asset.id,
            fileId: file.id,
            path: verifiedEntry.path,
            displayName: String(asset.name || file.original_name || basename(realTarget)),
          }
        }
      } catch (error) {
        if (error?.code === 'asset-not-found' || error?.code === 'path-not-found' || error?.code === 'ENOENT' || error?.code === 'path-denied') {
          continue
        }
        throw error
      }
    }
  }

  if (typeof artifacts?.list === 'function' && typeof paths?.artifactsDir === 'string' && paths.artifactsDir.trim()) {
    const verifiedArtTarget = verifyContainedVaultFile(realTarget, paths.artifactsDir)
    if (verifiedArtTarget.ok && MEDIA_EXT_RE.test(verifiedArtTarget.path) && !/\.(?:svgz?|html?)$/i.test(verifiedArtTarget.path)) {
      for (const art of artifacts.list()) {
        if (!art?.id || typeof art.content_ref !== 'string' || !art.content_ref) continue
        const candidateArt = join(paths.dir, ...art.content_ref.split('/'))
        const verifiedEntry = verifyContainedVaultFile(candidateArt, paths.artifactsDir)
        if (verifiedEntry.ok && verifiedEntry.path === verifiedArtTarget.path) {
          return {
            ok: true,
            libraryAssetId: `${ARTIFACT_PREFIX}${art.id}`,
            fileId: 'content',
            path: verifiedEntry.path,
            displayName: String(art.title || basename(verifiedEntry.path)),
          }
        }
      }
    }
  }
  return { ok: false, reason: 'not-managed', message: 'file is not registered in the asset library' }
}

/**
 * Resolve an `@asset/...` or `@assets/...` virtual reference to a verified canonical local video path.
 *
 * @param {{ library: { getView: Function }, paths?: { dir?: string } }} deps
 * @param {string} rawRef
 */
export function resolveAssetLocalVideo({ library, paths }, rawRef) {
  const dynamicCategories = typeof library?.listCategories === 'function' ? library.listCategories() : []
  const parsed = parseAssetRef(rawRef, dynamicCategories)
  if (!parsed.ok) return parsed

  let asset = library.getView(parsed.idOrHandle)
  if (!asset && !parsed.requestedName) {
    const ext = videoExtOf(parsed.idOrHandle)
    if (ext) {
      asset = library.getView(parsed.idOrHandle.slice(0, -ext.length))
    }
  }
  if (!asset) {
    return {
      ok: false,
      reason: 'not-found',
      message: `asset not found for virtual reference: ${rawRef}`,
    }
  }

  const file = pickVideoFile(asset.files, parsed.requestedName)
  if (!file) {
    return {
      ok: false,
      reason: 'no-local-video',
      assetId: asset.id,
      message: `asset ${asset.id} has no local video file`,
    }
  }

  const verified = verifyAssetVideoFile(file, paths)
  if (!verified.ok) return verified
  return { ok: true, path: verified.path, assetId: asset.id }
}
