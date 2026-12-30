/**
 * Host-side media authorization for `clip_edit` (`import_media` and `relink_media`).
 *
 * Resolves workspace-bounded local paths, global asset library files, canvas
 * upstream nodes, and project assets through the shared Host seams
 * (`mediaResolver`, `workflowClip`, `assetLibrary`) and mints opaque transfer
 * URLs for handle-based sources without exposing host filesystem paths.
 */
import { constants as fsConstants, realpathSync, statSync } from 'node:fs'
import { lstat as fsLstat, open as fsOpen, realpath as fsRealpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, parse as parsePath, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ClipDomainError, safeClipLabel } from '../errors.js'
import { resolveWorkflowBinding } from '../live/command-broker.js'
import { getBuiltInEditingTemplate, getBuiltInGraphicTemplate, resolveCustomGraphicTemplate } from '../templates/catalog.js'
import { sniffMime } from './clipVault.js'

const LOCAL_MEDIA_ROUTE = '/omnimux-workflow/api/local-file'
const MEDIA_FILE_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|mp3|m4a|aac|wav|flac|ogg|opus|png|jpe?g|webp|gif|avif|bmp)$/i
const WORKSPACE_ID_RE = /^ws_[A-Za-z0-9_-]{1,128}$/u
const LEFT_PATH_DELIM_RE = /^[\s@'"`(\[{<（【「『《,;:，；：。、]$/u
const RIGHT_PATH_DELIM_RE = /^[\s'"`)\]}>）】」』》,;:!?，；：。、！？]$/u
const EXPECTED_MISSING_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'ELOOP'])
const URL_SCHEME_RE = /^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|(?:blob|data|file|javascript):)/i
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u
const DARWIN_OS_ROOT_SYMLINKS = new Map([
  ['/var', '/private/var'],
  ['/tmp', '/private/tmp'],
])

async function hasNonOsSymlinkInChain(normalizedPath) {
  const { root } = parsePath(normalizedPath)
  const rel = normalizedPath.slice(root.length)
  const parts = rel.split(sep).filter(Boolean)
  let current = root
  for (let i = 0; i < parts.length; i += 1) {
    current = join(current, parts[i])
    let st
    try {
      st = await fsLstat(current)
    } catch (error) {
      if (!EXPECTED_MISSING_CODES.has(error?.code)) {
        console.warn('[omnimux-clip] ancestor lstat failed for user-referenced media:', error?.code ?? error?.message ?? error)
      }
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && i === 0 && DARWIN_OS_ROOT_SYMLINKS.has(current)) {
        try {
          if (await fsRealpath(current) === DARWIN_OS_ROOT_SYMLINKS.get(current)) continue
        } catch (error) {
          console.warn('[omnimux-clip] macOS root symlink check failed:', error?.code ?? error?.message ?? error)
          return true
        }
      }
      return true
    }
    if (i < parts.length - 1 && !st.isDirectory()) return true
    if (i === parts.length - 1 && (!st.isFile() || st.size <= 0)) return true
  }
  return false
}

function buildCandidatePathForms(rawInput, normalized, realPath) {
  const forms = new Set()
  const add = (value) => {
    if (typeof value === 'string' && value.length > 0) {
      forms.add(value)
      if (value.includes(' ')) forms.add(value.replace(/ /g, '\\ '))
    }
  }
  const home = homedir()
  const homePrefix = home ? (home.endsWith(sep) ? home : `${home}${sep}`) : ''
  for (const candidate of [rawInput.trim(), normalized, realPath]) {
    add(candidate)
    if (homePrefix && candidate.startsWith(homePrefix)) {
      const rel = candidate.slice(homePrefix.length)
      add(`~/${rel.split(sep).join('/')}`)
      if (process.platform === 'win32') add(`~\\${rel}`)
    }
  }
  if (realPath.startsWith('/private/var/') || realPath.startsWith('/private/tmp/')) {
    add(realPath.slice('/private'.length))
  }
  for (const candidate of [normalized, realPath]) {
    const fileUrl = pathToFileURL(candidate).href
    add(fileUrl)
    try {
      const decoded = decodeURI(fileUrl)
      if (decoded !== fileUrl) add(decoded)
    } catch (error) {
      console.warn('[omnimux-clip] failed to decode candidate file URL:', error?.message ?? error)
    }
  }
  return [...forms]
}

function textMentionsPathAtBoundary(text, candidateForm) {
  if (typeof text !== 'string' || !text || !candidateForm) return false
  const haystack = process.platform === 'win32' ? text.toLowerCase() : text
  const needle = process.platform === 'win32' ? candidateForm.toLowerCase() : candidateForm
  let start = 0
  while (start <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, start)
    if (idx === -1) return false
    const prev = idx > 0 ? text[idx - 1] : ''
    const nextIdx = idx + needle.length
    const next = nextIdx < text.length ? text[nextIdx] : ''
    if ((prev === '' || LEFT_PATH_DELIM_RE.test(prev)) && (next === '' || RIGHT_PATH_DELIM_RE.test(next))) {
      return true
    }
    start = idx + 1
  }
  return false
}

function extractHumanMessageTexts(content) {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []
  const texts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text)
    } else if (block.type === 'file') {
      for (const value of [block.path, block.uri, block.displayPath, block.attachment?.path]) {
        if (typeof value === 'string' && value.trim()) texts.push(value)
      }
    }
  }
  return texts
}

async function sessionHumanUserMentionedAny(session, forms, signal) {
  if (!session || forms.length === 0) return false
  const matchesAny = (content) => {
    const texts = extractHumanMessageTexts(content)
    return texts.some((text) => forms.some((form) => textMentionsPathAtBoundary(text, form)))
  }
  if (typeof session.deriveMessages === 'function') {
    try {
      const messages = session.deriveMessages()
      if (Array.isArray(messages)) {
        for (const msg of messages) {
          if (msg?.role === 'user' && msg?.source?.kind === 'user' && matchesAny(msg.content)) {
            return true
          }
        }
      }
    } catch (error) {
      console.warn('[omnimux-clip] session.deriveMessages failed during media authorization:', error?.message ?? error)
    }
  }
  if (typeof session.readEvents === 'function') {
    if (signal?.aborted) return false
    try {
      const events = await session.readEvents()
      if (Array.isArray(events)) {
        for (const ev of events) {
          if (ev?.type === 'user/message' && ev?.data?.source?.kind === 'user' && (ev.data.role === undefined || ev.data.role === 'user')) {
            if (matchesAny(ev.data.content)) return true
          }
        }
      }
    } catch (error) {
      console.warn('[omnimux-clip] session.readEvents failed during media authorization:', error?.message ?? error)
    }
  }
  return false
}

export async function authorizeSessionUserReferencedMedia(rawRef, session, signal) {
  if (!session || typeof rawRef !== 'string') return null
  const trimmed = rawRef.trim()
  if (!trimmed || trimmed.includes('\0') || URL_SCHEME_RE.test(trimmed)) return null
  let expanded = trimmed
  if (trimmed.startsWith('~/') || (process.platform === 'win32' && trimmed.startsWith('~\\'))) {
    const home = homedir()
    if (!home) return null
    expanded = join(home, trimmed.slice(2))
  }
  if (!isAbsolute(expanded)) return null
  const normalized = resolve(expanded)
  if (!MEDIA_FILE_RE.test(normalized)) return null
  if (await hasNonOsSymlinkInChain(normalized)) return null
  let realPath
  try {
    realPath = await fsRealpath(normalized)
  } catch (error) {
    if (!EXPECTED_MISSING_CODES.has(error?.code)) {
      console.warn('[omnimux-clip] realpath failed for user-referenced media:', error?.code ?? error?.message ?? error)
    }
    return null
  }
  if (!MEDIA_FILE_RE.test(realPath)) return null
  const forms = buildCandidatePathForms(trimmed, normalized, realPath)
  if (!(await sessionHumanUserMentionedAny(session, forms, signal))) return null
  let fh
  try {
    fh = await fsOpen(realPath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0))
    const st = await fh.stat()
    if (!st.isFile() || st.size <= 0) return null
    const sampleSize = Math.min(Number(st.size), 64)
    const head = Buffer.allocUnsafe(sampleSize)
    let readTotal = 0
    while (readTotal < sampleSize) {
      if (signal?.aborted) return null
      const { bytesRead } = await fh.read(head, readTotal, sampleSize - readTotal, readTotal)
      if (!bytesRead) break
      readTotal += bytesRead
    }
    const sniffed = sniffMime(head.subarray(0, readTotal))
    if (!sniffed) return null
    return `${LOCAL_MEDIA_ROUTE}?${new URLSearchParams({ path: realPath, rev: `${st.mtimeMs}:${st.size}` })}`
  } catch (error) {
    if (!EXPECTED_MISSING_CODES.has(error?.code)) {
      console.warn('[omnimux-clip] open/sniff failed for user-referenced media:', error?.code ?? error?.message ?? error)
    }
    return null
  } finally {
    if (fh) {
      await fh.close().catch((error) => {
        console.warn('[omnimux-clip] failed to close user-referenced media handle:', error?.code ?? error?.message ?? error)
      })
    }
  }
}

function canonicalSourceIdOf(handle) {
  if (!handle) return undefined
  if (handle.scope === 'project-asset') {
    return handle.assetId ? `project:${handle.workspaceId}:${handle.assetId}` : `project:${handle.workspaceId}:${handle.rel}`
  }
  if (handle.scope === 'library-file') {
    return `library:${handle.libraryAssetId}:${handle.fileId}`
  }
  if (handle.scope === 'inspiration-media') {
    return `inspiration:${handle.inspirationId}:${handle.mediaKey ?? 'video'}`
  }
  if (handle.scope === 'product-media') {
    return `product:${handle.productId}:${handle.mediaId}`
  }
  if (handle.scope === 'clip-vault') {
    return `vault:${handle.sha256}`
  }
  if (handle.scope === 'clip-output') {
    return `clip-output:${handle.category}:${handle.rel}`
  }
  if (handle.scope === 'workflow-media') {
    return `workflow-media:${handle.rel}`
  }
  if (handle.scope === 'influencer-media') {
    return `influencer-media:${handle.bucket}:${handle.rel}`
  }
  if (handle.scope === 'tiktok-selection-media') {
    return `tiktok-selection-media:${handle.rel}`
  }
  if (handle.scope === 'social-media') {
    return `social-media:${handle.bucket}:${handle.rel}`
  }
  if (handle.scope === 'hub-generation') {
    return `hub-generation:${handle.rel}`
  }
  return `canvas:${handle.workspaceId}:${handle.nodeId}:${handle.outputIndex}`
}

function mapManagedLookupError(res, fallbackMessage) {
  const reason = res?.reason
  const rawMessage = typeof res?.message === 'string' && res.message.trim() ? res.message.trim() : fallbackMessage
  const scrubbed = rawMessage
    .replace(/(['"`])(?:[A-Za-z]:\\|\\\\|\/|~\/)[^'"`]*\1/g, '$1[redacted]$1')
    .replace(/(?:[A-Za-z]:\\|\\\\|(?:^|[\s=,(])(?:\/|~\/))[^\s'"`),]+/g, ' [redacted]')
  const message = safeClipLabel(scrubbed, fallbackMessage)
  if (reason === 'not-found' || reason === 'no-local-media' || reason === 'no-local-video') {
    return ClipDomainError.mediaMissing(message)
  }
  if (reason === 'invalid-ref') {
    return ClipDomainError.invalidJson(message)
  }
  if (reason === 'unsupported-media') {
    return new ClipDomainError('unsupported-media', message)
  }
  return ClipDomainError.pathDenied(message)
}

export function workflowMediaUrl(source, cwd) {
  if (!cwd || typeof source !== 'string' || source.includes('\0')) {
    throw ClipDomainError.pathDenied('Select a workspace file, inspirationId, libraryAssetId, productId, @inspiration/{id}, @asset/{id}, or @product/{id}.')
  }
  let target = source
  if (source.startsWith(`${LOCAL_MEDIA_ROUTE}?`)) {
    target = new URL(source, 'http://localhost').searchParams.get('path')
  } else if (/^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|(?:blob|data|file|javascript):)/i.test(source)) {
    throw ClipDomainError.pathDenied('Clip tools accept workspace files, inspirationId, libraryAssetId, productId, @inspiration/{id}, @asset/{id}, or @product/{id}.')
  }
  if (!target) throw ClipDomainError.pathDenied('Select a workspace file, inspirationId, libraryAssetId, productId, @inspiration/{id}, @asset/{id}, or @product/{id}.')
  try {
    const root = realpathSync(cwd)
    const resolvedPath = realpathSync(resolve(root, target))
    const tail = relative(root, resolvedPath)
    if (!tail || tail === '..' || tail.startsWith(`..${sep}`) || isAbsolute(tail) || !MEDIA_FILE_RE.test(resolvedPath)) {
      throw new Error('Media is outside the workspace allowlist')
    }
    const stat = statSync(resolvedPath)
    if (!stat.isFile() || stat.size <= 0) throw new Error('Media is not a readable file')
    return `${LOCAL_MEDIA_ROUTE}?${new URLSearchParams({ path: resolvedPath, rev: `${stat.mtimeMs}:${stat.size}` })}`
  } catch {
    throw ClipDomainError.pathDenied('Media is outside the workspace or unsupported. Use inspirationId, libraryAssetId, productId, @inspiration/{id}, @asset/{id}, or @product/{id}.')
  }
}

function mapStatFailure(status) {
  if (status === 'access_denied') {
    throw ClipDomainError.pathDenied('Access to the requested media handle was denied.')
  }
  if (status === 'not_found') {
    throw ClipDomainError.mediaMissing('The requested media file was not found.')
  }
  if (status === 'digest_mismatch') {
    throw new ClipDomainError('media-version-mismatch', 'The media content digest no longer matches the expected version.')
  }
  if (status === 'unsupported') {
    throw new ClipDomainError('unsupported-media', 'The requested media file type is unsupported.')
  }
  throw new ClipDomainError('media-resolver-unavailable', 'The required Host media provider is unavailable.')
}

function pickDefaultLibraryFileId(asset) {
  const files = Array.isArray(asset?.files) ? asset.files : []
  if (!files.length) return undefined
  const isMedia = (file) => file && !file.isDirectory && (
    ['video', 'audio', 'image'].includes(file.kind)
    || (typeof file.name === 'string' && MEDIA_FILE_RE.test(file.name))
  )
  const cover = asset.cover_file_id ? files.find((file) => file.id === asset.cover_file_id && isMedia(file)) : undefined
  const chosen = cover ?? files.find(isMedia) ?? files[0]
  return typeof chosen?.id === 'string' && chosen.id ? chosen.id : undefined
}

async function authorizeHandleSource({
  handle,
  fallbackName,
  command,
  sessionId,
  getMediaResolver,
  mediaTransfers,
  signal,
}) {
  const resolver = getMediaResolver?.()
  if (!resolver || typeof resolver.stat !== 'function') {
    throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable.')
  }
  if (!mediaTransfers || typeof mediaTransfers.mint !== 'function') {
    throw new ClipDomainError('media-resolver-unavailable', 'Host media transfer service is unavailable.')
  }
  let stat
  try {
    stat = await resolver.stat(handle, { sessionId, projectBinding: command.binding }, signal)
  } catch (error) {
    if (error instanceof ClipDomainError) throw error
    if (error?.code === 'access-denied' || error?.code === 'outside-project-boundary') {
      throw ClipDomainError.pathDenied('Access to the requested media handle was denied.')
    }
    if (error?.code === 'needs-provider') {
      throw new ClipDomainError('media-resolver-unavailable', 'The required Host media provider is unavailable.')
    }
    if (error?.code === 'invalid-media-handle') {
      throw ClipDomainError.invalidJson('The media handle is invalid.')
    }
    throw error
  }
  if (stat?.status !== 'ok' || !stat.canonicalHandle || !stat.currentSha256) {
    mapStatFailure(stat?.status)
  }
  const displayName = (typeof stat.displayName === 'string' && stat.displayName.trim())
    || (typeof fallbackName === 'string' && fallbackName.trim())
    || 'media'
  const { transferUrl } = mediaTransfers.mint({
    handle: stat.canonicalHandle,
    sha256: stat.currentSha256,
    mimeType: stat.mimeType,
    size: stat.size,
    displayName,
    sessionId,
    projectId: command.projectId,
    binding: command.binding,
  })
  return {
    transferUrl,
    handle: stat.canonicalHandle,
    sha256: stat.currentSha256,
    mimeType: stat.mimeType,
    name: displayName,
    sourceId: canonicalSourceIdOf(stat.canonicalHandle),
  }
}

async function resolveSelectorHandle(selector, {
  command,
  sessionId,
  session,
  cwd,
  getMediaResolver,
  getWorkflowClip,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  signal,
  label,
}) {
  const { path, sourceUrl, inspirationId, mediaKey, productId, productMediaId, libraryAssetId, fileId, canvasNodeId, outputIndex, projectAssetId, workspaceId: requestedWorkspaceId, motionClipId } = selector
  const hasPath = path !== undefined || sourceUrl !== undefined
  const hasInspiration = inspirationId !== undefined
  const hasProduct = productId !== undefined
  const hasLibrary = libraryAssetId !== undefined
  const hasCanvasNode = canvasNodeId !== undefined
  const hasProjectAsset = projectAssetId !== undefined
  const hasMotionClip = motionClipId !== undefined
  const kindCount = Number(hasPath) + Number(hasInspiration) + Number(hasProduct) + Number(hasLibrary) + Number(hasCanvasNode) + Number(hasProjectAsset) + Number(hasMotionClip)
  if (kindCount !== 1 || (path !== undefined && sourceUrl !== undefined)) {
    throw ClipDomainError.invalidJson(`${label} requires exactly one of path/sourceUrl, inspirationId, productId, libraryAssetId, canvasNodeId, projectAssetId, or motionClipId.`)
  }
  if (mediaKey !== undefined && !hasInspiration) {
    throw ClipDomainError.invalidJson(`${label}.mediaKey requires inspirationId.`)
  }
  if (productMediaId !== undefined && !hasProduct) {
    throw ClipDomainError.invalidJson(`${label}.productMediaId requires productId.`)
  }
  if (fileId !== undefined && !hasLibrary) {
    throw ClipDomainError.invalidJson(`${label}.fileId requires libraryAssetId.`)
  }
  if (outputIndex !== undefined && !hasCanvasNode) {
    throw ClipDomainError.invalidJson(`${label}.outputIndex requires canvasNodeId.`)
  }
  if (requestedWorkspaceId !== undefined && !hasCanvasNode && !hasProjectAsset) {
    throw ClipDomainError.invalidJson(`${label}.workspaceId is only supported with canvasNodeId or projectAssetId.`)
  }

  if (hasInspiration) {
    return {
      kind: 'handle',
      handle: {
        v: 1,
        scope: 'inspiration-media',
        inspirationId,
        mediaKey: mediaKey ?? 'video',
      },
    }
  }

  if (hasProduct) {
    if (typeof productId !== 'string' || !productId || CONTROL_CHAR_RE.test(productId) || productId.includes('/') || productId.includes('\\') || productId === '.' || productId === '..') {
      throw ClipDomainError.invalidJson(`${label}.productId is invalid.`)
    }
    if (productMediaId !== undefined && (typeof productMediaId !== 'string' || !productMediaId || CONTROL_CHAR_RE.test(productMediaId) || productMediaId.includes('/') || productMediaId.includes('\\') || productMediaId === '.' || productMediaId === '..')) {
      throw ClipDomainError.invalidJson(`${label}.productMediaId is invalid.`)
    }
    const lib = getProductsLibrary?.()
    if (!lib || typeof lib.resolveManagedMedia !== 'function') {
      throw new ClipDomainError('media-resolver-unavailable', 'Product library service is unavailable.')
    }
    const ref = productMediaId !== undefined
      ? `@product/${productId}/${productMediaId}`
      : `@product/${productId}`
    const res = await lib.resolveManagedMedia(ref)
    if (!res?.ok) throw mapManagedLookupError(res, 'Could not resolve product media reference.')
    return {
      kind: 'handle',
      handle: { v: 1, scope: 'product-media', productId: res.productId, mediaId: res.mediaId },
      fallbackName: res.displayName,
    }
  }

  if (hasPath) {
    const rawRef = path ?? sourceUrl
    let candidatePath = rawRef
    if (typeof rawRef === 'string') {
      const trimmed = rawRef.trim()
      if (/^(?:@|asset:|rival:|\/omnimux-workflow\/api\/workspaces\/|\/omnimux-workflow\/media\/|\/omnimux\/api\/media\/file\?)/i.test(trimmed)) {
        const resolver = getMediaResolver?.()
        if (resolver && typeof resolver.resolveReference === 'function') {
          const resolved = await resolver.resolveReference(trimmed, { sessionId, projectBinding: command?.binding }, signal)
          if (resolved?.ok && resolved.handle) {
            return { kind: 'handle', handle: resolved.handle, fallbackName: resolved.displayName }
          }
          if (resolved?.reason === 'not-managed' && typeof resolved.unwrappedPath === 'string' && resolved.unwrappedPath) {
            candidatePath = resolved.unwrappedPath
          } else if (resolved && resolved.reason !== 'not-managed') {
            throw mapManagedLookupError(resolved, 'Could not resolve media reference.')
          }
        }
      }
      if (candidatePath === rawRef && trimmed.startsWith('@')) {
        if (trimmed.startsWith('@inspiration/') || trimmed.startsWith('@materials/trending/')) {
          const lib = getInspirationLibrary?.()
          if (!lib || typeof lib.resolveManagedMedia !== 'function') {
            throw new ClipDomainError('media-resolver-unavailable', 'Inspiration library service is unavailable.')
          }
          const res = await lib.resolveManagedMedia(trimmed)
          if (!res?.ok) throw mapManagedLookupError(res, 'Could not resolve inspiration media reference.')
          return {
            kind: 'handle',
            handle: { v: 1, scope: 'inspiration-media', inspirationId: res.inspirationId, mediaKey: res.mediaKey ?? 'video' },
            fallbackName: res.displayName,
          }
        }
        const matchesDynamicAssetCategory = () => {
          if (!trimmed.startsWith('@') || !trimmed.includes('/')) return false
          const lib = getAssetLibrary?.()
          const categories = typeof lib?.listCategories === 'function' ? lib.listCategories() : []
          if (!Array.isArray(categories)) return false
          return categories.some((cat) => {
            const label = (typeof cat?.name === 'string' && cat.name.trim())
              ? cat.name.trim()
              : (typeof cat?.zh === 'string' ? cat.zh.trim() : '')
            return Boolean(label) && trimmed.startsWith(`@${label}/`)
          })
        }
        if (trimmed.startsWith('@asset/') || trimmed.startsWith('@assets/') || trimmed.startsWith('@materials/assets/') || /^@(?:角色|场景|道具|特效素材|素材|风格|风格包|声音|服饰|姿势|配饰|家具|动物|灯光|提示词|知识包|未分类|自定义)\//.test(trimmed) || matchesDynamicAssetCategory()) {
          const lib = getAssetLibrary?.()
          if (!lib || typeof lib.resolveManagedMedia !== 'function') {
            throw new ClipDomainError('media-resolver-unavailable', 'Asset library service is unavailable.')
          }
          const res = await lib.resolveManagedMedia(trimmed)
          if (!res?.ok) throw mapManagedLookupError(res, 'Could not resolve asset library reference.')
          return {
            kind: 'handle',
            handle: { v: 1, scope: 'library-file', libraryAssetId: res.libraryAssetId, fileId: res.fileId },
            fallbackName: res.displayName,
          }
        }
        if (trimmed.startsWith('@product/') || trimmed.startsWith('@products/') || trimmed.startsWith('@产品/') || trimmed.startsWith('@materials/products/')) {
          const lib = getProductsLibrary?.()
          if (!lib || typeof lib.resolveManagedMedia !== 'function') {
            throw new ClipDomainError('media-resolver-unavailable', 'Product library service is unavailable.')
          }
          const res = await lib.resolveManagedMedia(trimmed)
          if (!res?.ok) throw mapManagedLookupError(res, 'Could not resolve product media reference.')
          return {
            kind: 'handle',
            handle: { v: 1, scope: 'product-media', productId: res.productId, mediaId: res.mediaId },
            fallbackName: res.displayName,
          }
        }
        if (/^@(?:\/|~\/|~\\|[A-Za-z]:[\\/])/.test(trimmed)) {
          candidatePath = trimmed.slice(1)
        } else {
          throw ClipDomainError.pathDenied('Unsupported virtual reference. Use @inspiration/{id}, @asset/{id}, @product/{id}, or a workspace file.')
        }
      }
    }
    try {
      return { kind: 'workspace-url', sourceUrl: workflowMediaUrl(candidatePath, cwd) }
    } catch (error) {
      if (error instanceof ClipDomainError && error.code === 'path-denied') {
        if (typeof candidatePath === 'string' && isAbsolute(candidatePath) && !candidatePath.includes('\0')) {
          const resolver = getMediaResolver?.()
          if (resolver && typeof resolver.resolveReference === 'function') {
            const managed = await resolver.resolveReference(candidatePath, { sessionId, projectBinding: command?.binding }, signal)
            if (managed?.ok && managed.handle) {
              return { kind: 'handle', handle: managed.handle, fallbackName: managed.displayName }
            }
            if (managed && managed.reason !== 'not-managed') {
              throw mapManagedLookupError(managed, 'Media path is denied or unsupported.')
            }
          }
          const inspLib = getInspirationLibrary?.()
          if (inspLib && typeof inspLib.resolveManagedMedia === 'function') {
            const inspRes = await inspLib.resolveManagedMedia(candidatePath)
            if (inspRes?.ok) {
              return {
                kind: 'handle',
                handle: { v: 1, scope: 'inspiration-media', inspirationId: inspRes.inspirationId, mediaKey: inspRes.mediaKey ?? 'video' },
                fallbackName: inspRes.displayName,
              }
            }
          }
          const assetLib = getAssetLibrary?.()
          if (assetLib && typeof assetLib.resolveManagedMedia === 'function') {
            const assetRes = await assetLib.resolveManagedMedia(candidatePath)
            if (assetRes?.ok) {
              return {
                kind: 'handle',
                handle: { v: 1, scope: 'library-file', libraryAssetId: assetRes.libraryAssetId, fileId: assetRes.fileId },
                fallbackName: assetRes.displayName,
              }
            }
          }
          const productsLib = getProductsLibrary?.()
          if (productsLib && typeof productsLib.resolveManagedMedia === 'function') {
            const productRes = await productsLib.resolveManagedMedia(candidatePath)
            if (productRes?.ok) {
              return {
                kind: 'handle',
                handle: { v: 1, scope: 'product-media', productId: productRes.productId, mediaId: productRes.mediaId },
                fallbackName: productRes.displayName,
              }
            }
          }
        }
        const sessionUrl = await authorizeSessionUserReferencedMedia(candidatePath, session, signal)
        if (sessionUrl) {
          return { kind: 'workspace-url', sourceUrl: sessionUrl }
        }
      }
      throw error
    }
  }

  if (hasMotionClip) {
    const motion = getMotionService?.()
    if (!motion || typeof motion.resolveVaultHandle !== 'function') {
      throw new ClipDomainError('motion-render-failed', 'Host motion clip service is unavailable.')
    }
    const resolved = await motion.resolveVaultHandle(motionClipId)
    return { kind: 'handle', handle: resolved.handle, fallbackName: resolved.name }
  }

  if (hasLibrary) {
    let resolvedFileId = fileId
    let fallbackName
    if (!resolvedFileId) {
      const assetLibrary = getAssetLibrary?.()
      if (!assetLibrary || typeof assetLibrary.getAsset !== 'function') {
        throw new ClipDomainError('media-resolver-unavailable', 'Asset library service is unavailable.')
      }
      const asset = assetLibrary.getAsset(libraryAssetId)
      if (!asset) throw ClipDomainError.mediaMissing(`Library asset not found: ${libraryAssetId}`)
      resolvedFileId = pickDefaultLibraryFileId(asset)
      if (!resolvedFileId) throw ClipDomainError.mediaMissing(`Library asset has no media files: ${libraryAssetId}`)
      fallbackName = asset.name
    }
    return {
      kind: 'handle',
      handle: { v: 1, scope: 'library-file', libraryAssetId, fileId: resolvedFileId },
      fallbackName,
    }
  }

  // Canvas-node or project-asset reference: enforce strict workspace & session boundary.
  const binding = command?.binding
  if (requestedWorkspaceId !== undefined) {
    if (!WORKSPACE_ID_RE.test(requestedWorkspaceId)) {
      throw ClipDomainError.invalidJson(`${label}.workspaceId is invalid.`)
    }
    if (binding && requestedWorkspaceId !== binding.workspaceId) {
      throw ClipDomainError.pathDenied('Cross-workspace media reference is denied.')
    }
  }
  const workspaceId = requestedWorkspaceId ?? binding?.workspaceId
  if (!workspaceId) {
    throw ClipDomainError.pathDenied('A canvas workspace binding is required to reference canvas or project assets.')
  }
  const workflow = getWorkflowClip?.()
  if (binding) {
    resolveWorkflowBinding(workflow, binding, sessionId)
  }

  if (hasCanvasNode) {
    return {
      kind: 'handle',
      handle: {
        v: 1,
        scope: 'canvas-node',
        workspaceId,
        nodeId: canvasNodeId,
        outputIndex: outputIndex ?? 0,
      },
    }
  }

  if (!workflow || typeof workflow.resolveProjectAsset !== 'function') {
    throw new ClipDomainError('needs-workflow-clip', 'The canvas workflow service is unavailable.')
  }
  let asset
  try {
    asset = workflow.resolveProjectAsset(workspaceId, projectAssetId, sessionId)
  } catch (error) {
    if (error?.code === 'outside-project-boundary') {
      throw ClipDomainError.pathDenied('The requested project asset is outside this conversation workspace.')
    }
    throw error
  }
  if (!asset?.handle) {
    throw ClipDomainError.mediaMissing(`Project asset not found: ${projectAssetId}`)
  }
  return { kind: 'handle', handle: asset.handle, fallbackName: asset.name }
}

export async function resolveAuthorizedSelector(selector, {
  command = {},
  sessionId,
  session,
  cwd,
  getMediaResolver,
  getWorkflowClip,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  signal,
  label = 'media',
}) {
  const target = await resolveSelectorHandle(selector, {
    command,
    sessionId,
    session,
    cwd,
    getMediaResolver,
    getWorkflowClip,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    signal,
    label,
  })
  if (target.kind === 'workspace-url') {
    const url = new URL(target.sourceUrl, 'http://localhost')
    return { kind: 'local-file', filePath: url.searchParams.get('path'), sourceUrl: target.sourceUrl }
  }
  const resolver = getMediaResolver?.()
  if (!resolver || typeof resolver.stat !== 'function') {
    throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable.')
  }
  let stat
  try {
    stat = await resolver.stat(target.handle, { sessionId, projectBinding: command.binding }, signal)
  } catch (error) {
    if (error instanceof ClipDomainError) throw error
    if (error?.code === 'access-denied' || error?.code === 'outside-project-boundary') {
      throw ClipDomainError.pathDenied('Access to the requested media handle was denied.')
    }
    if (error?.code === 'needs-provider') {
      throw new ClipDomainError('media-resolver-unavailable', 'The required Host media provider is unavailable.')
    }
    if (error?.code === 'invalid-media-handle') {
      throw ClipDomainError.invalidJson('The media handle is invalid.')
    }
    throw error
  }
  if (stat?.status !== 'ok' || !stat.canonicalHandle || !stat.currentSha256) {
    mapStatFailure(stat?.status)
  }
  const displayName = (typeof stat.displayName === 'string' && stat.displayName.trim())
    || (typeof target.fallbackName === 'string' && target.fallbackName.trim())
    || 'media'
  return {
    kind: 'resolved-handle',
    handle: stat.canonicalHandle,
    sha256: stat.currentSha256,
    mimeType: stat.mimeType,
    size: stat.size,
    displayName,
    sourceId: canonicalSourceIdOf(stat.canonicalHandle),
  }
}

async function authorizeSourceSelector(selector, {
  command,
  sessionId,
  session,
  cwd,
  getMediaResolver,
  getWorkflowClip,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  mediaTransfers,
  signal,
  label,
}) {
  const target = await resolveSelectorHandle(selector, {
    command,
    sessionId,
    session,
    cwd,
    getMediaResolver,
    getWorkflowClip,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    signal,
    label,
  })
  if (target.kind === 'workspace-url') {
    return { sourceUrl: target.sourceUrl }
  }
  const resolvedMedia = await authorizeHandleSource({
    handle: target.handle,
    fallbackName: target.fallbackName,
    command,
    sessionId,
    getMediaResolver,
    mediaTransfers,
    signal,
  })
  return { resolvedMedia }
}

/**
 * Authorize all media-bearing operations in a `clip_edit` command on the Host.
 */
export async function authorizeClipEditOperations(args, context) {
  const operations = []
  const rawOperations = Array.isArray(args.operations) ? args.operations : []
  for (const op of rawOperations) {
    if (op && typeof op === 'object' && Object.hasOwn(op, 'resolvedTemplate')) {
      throw ClipDomainError.invalidJson('resolvedTemplate is reserved for Host template resolution.')
    }
    if (op.type === 'import_media') {
      const {
        path, sourceUrl, inspirationId, mediaKey, productId, productMediaId, libraryAssetId, fileId, canvasNodeId, outputIndex, projectAssetId, workspaceId, motionClipId,
        ...rest
      } = op
      const authorized = await authorizeSourceSelector(
        { path, sourceUrl, inspirationId, mediaKey, productId, productMediaId, libraryAssetId, fileId, canvasNodeId, outputIndex, projectAssetId, workspaceId, motionClipId },
        { ...context, label: 'import_media' },
      )
      operations.push({ ...rest, ...authorized })
    } else if (op.type === 'relink_media') {
      const { source, ...rest } = op
      const authorized = await authorizeSourceSelector(source ?? {}, { ...context, label: 'relink_media.source' })
      operations.push({ ...rest, ...authorized })
    } else if (op.type === 'add_graphic_instance') {
      const hasBuiltin = op.templateId !== undefined
      const hasLibrary = op.libraryAssetId !== undefined
      if (Number(hasBuiltin) + Number(hasLibrary) !== 1) {
        throw ClipDomainError.invalidJson('add_graphic_instance requires exactly one of templateId or libraryAssetId.')
      }
      if (op.fileId !== undefined && !hasLibrary) {
        throw ClipDomainError.invalidJson('add_graphic_instance.fileId requires libraryAssetId.')
      }
      if (hasLibrary) {
        const { template, libraryAssetId, fileId } = await resolveCustomGraphicTemplate(
          { libraryAssetId: op.libraryAssetId, fileId: op.fileId },
          context,
        )
        const { libraryAssetId: _lib, fileId: _file, ...rest } = op
        operations.push({ ...rest, resolvedTemplate: template, customSource: { libraryAssetId, fileId } })
      } else {
        if (!getBuiltInGraphicTemplate(op.templateId)) {
          throw new ClipDomainError('template-not-found', `Graphic template not found: ${op.templateId}`)
        }
        operations.push(op)
      }
    } else if (op.type === 'apply_editing_template') {
      if (!getBuiltInEditingTemplate(op.templateId)) {
        throw new ClipDomainError('template-not-found', `Editing template not found: ${op.templateId}`)
      }
      operations.push(op)
    } else {
      operations.push(op)
    }
  }
  return { ...args, operations }
}
