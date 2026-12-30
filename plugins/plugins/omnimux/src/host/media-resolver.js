/**
 * Neutral federated media resolver seam (`mediaResolver`).
 *
 * The execution hub owns ONLY the stateless scope registry and handle
 * validation. Domain plugins register their own storage-backed providers
 * via `ctx.effect(() => mediaResolver.registerProvider(...))` and keep
 * full ownership of their files, ledgers, and workspace/session ACLs.
 */

import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { classifyVirtualReference } from '../workbench/virtual-ref-parser.js'

export const MEDIA_HANDLE_SCOPES = Object.freeze([
  'project-asset',
  'library-file',
  'clip-vault',
  'canvas-node',
  'inspiration-media',
  'product-media',
  'clip-output',
  'workflow-media',
  'influencer-media',
  'tiktok-selection-media',
  'social-media',
  'hub-generation',
])

const VIRTUAL_REF_SCOPE_MAP = Object.freeze({
  inspiration: 'inspiration-media',
  asset: 'library-file',
  product: 'product-media',
})
const CLIP_OUTPUT_CATEGORIES = new Set(['exports', 'snapshots'])
const INFLUENCER_BUCKETS = new Set(['cache', 'outputs', 'uploads'])
const SOCIAL_BUCKETS = new Set(['objects', 'evidence'])

const SCOPE_SET = new Set(MEDIA_HANDLE_SCOPES)
const SHA256_RE = /^[a-f0-9]{64}$/u
const WORKSPACE_ID_RE = /^ws_[A-Za-z0-9_-]{1,128}$/u
const REF_ID_RE = /^[\p{L}\p{N}_.:-]{1,256}$/u
const FORBIDDEN_SCHEME_RE = /^(?:blob|data|file|javascript|https?):/iu
const MIME_RE = /^(?:video|audio|image)\/[a-z0-9.+-]+$/iu

export class MediaResolverError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message)
    this.name = 'MediaResolverError'
    this.code = code
  }
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function isRefId(value) {
  return typeof value === 'string' && REF_ID_RE.test(value) && !FORBIDDEN_SCHEME_RE.test(value)
}

function isSafeRelativePosixPath(value) {
  if (typeof value !== 'string' || !value || value.length > 2048) return false
  if (value.startsWith('/') || value.includes('\\') || /[\x00-\x1f\x7f]/u.test(value)) return false
  const parts = value.split('/')
  return parts.every((part) => part && part !== '.' && part !== '..' && !part.includes(':'))
}

/**
 * Validate and normalize a version-1 MediaHandle.
 * Returns a clean defensive copy, or throws `MediaResolverError('invalid-media-handle', ...)`.
 *
 * @param {unknown} raw
 */
export function validateMediaHandle(raw) {
  if (!isPlainRecord(raw) || raw.v !== 1 || typeof raw.scope !== 'string' || !SCOPE_SET.has(raw.scope)) {
    throw new MediaResolverError('invalid-media-handle', 'Media handle must be a valid v1 handle with a known scope.')
  }
  let sha256
  if (raw.sha256 !== undefined) {
    if (typeof raw.sha256 !== 'string' || !SHA256_RE.test(raw.sha256)) {
      throw new MediaResolverError('invalid-media-handle', 'Media handle sha256 must be 64 lowercase hex characters.')
    }
    sha256 = raw.sha256
  }
  if (raw.scope === 'project-asset') {
    if (typeof raw.workspaceId !== 'string' || !WORKSPACE_ID_RE.test(raw.workspaceId)) {
      throw new MediaResolverError('invalid-media-handle', 'project-asset handle requires a valid workspaceId.')
    }
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'project-asset handle requires a safe project-relative POSIX path.')
    }
    if (raw.assetId !== undefined && !isRefId(raw.assetId)) {
      throw new MediaResolverError('invalid-media-handle', 'project-asset assetId must be a valid reference ID.')
    }
    return {
      v: 1,
      scope: 'project-asset',
      workspaceId: raw.workspaceId,
      ...(raw.assetId !== undefined ? { assetId: raw.assetId } : {}),
      rel: raw.rel,
      ...(sha256 ? { sha256 } : {}),
    }
  }
  if (raw.scope === 'library-file') {
    if (!isRefId(raw.libraryAssetId) || !isRefId(raw.fileId)) {
      throw new MediaResolverError('invalid-media-handle', 'library-file handle requires valid libraryAssetId and fileId.')
    }
    let subPath
    if (raw.subPath !== undefined) {
      if (!isSafeRelativePosixPath(raw.subPath)) {
        throw new MediaResolverError('invalid-media-handle', 'library-file subPath must be a safe relative POSIX path.')
      }
      subPath = raw.subPath
    }
    return {
      v: 1,
      scope: 'library-file',
      libraryAssetId: raw.libraryAssetId,
      fileId: raw.fileId,
      ...(subPath !== undefined ? { subPath } : {}),
      ...(sha256 ? { sha256 } : {}),
    }
  }
  if (raw.scope === 'clip-vault') {
    if (!sha256) {
      throw new MediaResolverError('invalid-media-handle', 'clip-vault handle requires a 64-hex sha256 digest.')
    }
    if (typeof raw.mimeType !== 'string' || !MIME_RE.test(raw.mimeType) || /^image\/svg/iu.test(raw.mimeType)) {
      throw new MediaResolverError('invalid-media-handle', 'clip-vault handle requires a supported non-SVG media mimeType.')
    }
    if (!Number.isSafeInteger(raw.size) || raw.size <= 0) {
      throw new MediaResolverError('invalid-media-handle', 'clip-vault handle requires a positive integer size.')
    }
    return {
      v: 1,
      scope: 'clip-vault',
      sha256,
      mimeType: raw.mimeType.toLowerCase(),
      size: raw.size,
    }
  }
  if (raw.scope === 'inspiration-media') {
    if (!isRefId(raw.inspirationId)) {
      throw new MediaResolverError('invalid-media-handle', 'inspiration-media handle requires a valid inspirationId.')
    }
    const mediaKey = raw.mediaKey === undefined ? 'video' : raw.mediaKey
    if (!isRefId(mediaKey)) {
      throw new MediaResolverError('invalid-media-handle', 'inspiration-media handle requires a valid mediaKey.')
    }
    return {
      v: 1,
      scope: 'inspiration-media',
      inspirationId: raw.inspirationId,
      mediaKey,
      ...(sha256 ? { sha256 } : {}),
    }
  }
  if (raw.scope === 'product-media') {
    if (!isRefId(raw.productId) || !isRefId(raw.mediaId)) {
      throw new MediaResolverError('invalid-media-handle', 'product-media handle requires valid productId and mediaId.')
    }
    return {
      v: 1,
      scope: 'product-media',
      productId: raw.productId,
      mediaId: raw.mediaId,
      ...(sha256 ? { sha256 } : {}),
    }
  }
  if (raw.scope === 'clip-output') {
    if (typeof raw.category !== 'string' || !CLIP_OUTPUT_CATEGORIES.has(raw.category)) {
      throw new MediaResolverError('invalid-media-handle', 'clip-output handle requires category "exports" or "snapshots".')
    }
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'clip-output handle requires a safe relative POSIX path.')
    }
    return { v: 1, scope: 'clip-output', category: raw.category, rel: raw.rel, ...(sha256 ? { sha256 } : {}) }
  }
  if (raw.scope === 'workflow-media') {
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'workflow-media handle requires a safe relative POSIX path.')
    }
    return { v: 1, scope: 'workflow-media', rel: raw.rel, ...(sha256 ? { sha256 } : {}) }
  }
  if (raw.scope === 'influencer-media') {
    if (typeof raw.bucket !== 'string' || !INFLUENCER_BUCKETS.has(raw.bucket)) {
      throw new MediaResolverError('invalid-media-handle', 'influencer-media handle requires bucket "cache", "outputs", or "uploads".')
    }
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'influencer-media handle requires a safe relative POSIX path.')
    }
    return { v: 1, scope: 'influencer-media', bucket: raw.bucket, rel: raw.rel, ...(sha256 ? { sha256 } : {}) }
  }
  if (raw.scope === 'tiktok-selection-media') {
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'tiktok-selection-media handle requires a safe relative POSIX path.')
    }
    return { v: 1, scope: 'tiktok-selection-media', rel: raw.rel, ...(sha256 ? { sha256 } : {}) }
  }
  if (raw.scope === 'social-media') {
    if (typeof raw.bucket !== 'string' || !SOCIAL_BUCKETS.has(raw.bucket)) {
      throw new MediaResolverError('invalid-media-handle', 'social-media handle requires bucket "objects" or "evidence".')
    }
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'social-media handle requires a safe relative POSIX path.')
    }
    return { v: 1, scope: 'social-media', bucket: raw.bucket, rel: raw.rel, ...(sha256 ? { sha256 } : {}) }
  }
  if (raw.scope === 'hub-generation') {
    if (!isSafeRelativePosixPath(raw.rel)) {
      throw new MediaResolverError('invalid-media-handle', 'hub-generation handle requires a safe relative POSIX path.')
    }
    return { v: 1, scope: 'hub-generation', rel: raw.rel, ...(sha256 ? { sha256 } : {}) }
  }
  // canvas-node
  if (typeof raw.workspaceId !== 'string' || !WORKSPACE_ID_RE.test(raw.workspaceId)) {
    throw new MediaResolverError('invalid-media-handle', 'canvas-node handle requires a valid workspaceId.')
  }
  if (!isRefId(raw.nodeId)) {
    throw new MediaResolverError('invalid-media-handle', 'canvas-node handle requires a valid nodeId.')
  }
  const outputIndex = raw.outputIndex === undefined ? 0 : raw.outputIndex
  if (!Number.isSafeInteger(outputIndex) || outputIndex < 0 || outputIndex > 256) {
    throw new MediaResolverError('invalid-media-handle', 'canvas-node outputIndex must be a small nonnegative integer.')
  }
  return {
    v: 1,
    scope: 'canvas-node',
    workspaceId: raw.workspaceId,
    nodeId: raw.nodeId,
    outputIndex,
    ...(sha256 ? { sha256 } : {}),
  }
}

/**
 * Create the neutral `mediaResolver` seam registered via `ctx.provide('mediaResolver', ...)`.
 */
export function createMediaResolver() {
  /** @type {Map<string, { scope: string, stat: Function, open: Function }>} */
  const providers = new Map()

  function registerProvider(provider) {
    if (!provider || typeof provider !== 'object' || !SCOPE_SET.has(provider.scope)
      || typeof provider.stat !== 'function' || typeof provider.open !== 'function') {
      throw new MediaResolverError('invalid-provider', 'Media provider requires a known scope and stat/open functions.')
    }
    providers.set(provider.scope, provider)
    return () => {
      if (providers.get(provider.scope) === provider) {
        providers.delete(provider.scope)
      }
    }
  }

  function requireProvider(scope) {
    const provider = providers.get(scope)
    if (!provider) {
      throw new MediaResolverError('needs-provider', `No media provider is registered for scope "${scope}".`)
    }
    return provider
  }

  async function stat(rawHandle, auth = {}, signal) {
    const handle = validateMediaHandle(rawHandle)
    const provider = requireProvider(handle.scope)
    return provider.stat(handle, auth, signal)
  }

  async function open(rawHandle, auth = {}, signal) {
    const handle = validateMediaHandle(rawHandle)
    const provider = requireProvider(handle.scope)
    return provider.open(handle, auth, signal)
  }

  async function resolveReference(rawRefOrPath, auth = {}, signal) {
    if (typeof rawRefOrPath !== 'string' || !rawRefOrPath.trim() || /[\x00-\x1f\x7f]/u.test(rawRefOrPath)) {
      return { ok: false, reason: 'invalid-ref', message: 'media reference must be a non-empty string' }
    }
    const raw = rawRefOrPath.trim()
    const classified = classifyVirtualReference(raw, { homeDir: homedir() })

    function normalizeProviderResult(scope, res) {
      if (!res?.ok) return res
      let handle
      try {
        handle = validateMediaHandle(res.handle)
      } catch (error) {
        return { ok: false, reason: 'invalid-media-handle', message: error?.message || 'provider returned invalid handle' }
      }
      if (res.path !== undefined && (typeof res.path !== 'string' || !isAbsolute(res.path))) {
        return { ok: false, reason: 'invalid-ref', message: 'provider returned non-absolute media path' }
      }
      return {
        ok: true,
        scope,
        handle,
        ...(res.path !== undefined ? { path: res.path } : {}),
        ...(res.mimeType ? { mimeType: res.mimeType } : {}),
        ...(res.displayName ? { displayName: res.displayName } : {}),
      }
    }

    if (classified.kind === 'inspiration' || classified.kind === 'asset' || classified.kind === 'product') {
      const scope = VIRTUAL_REF_SCOPE_MAP[classified.kind]
      const provider = providers.get(scope)
      if (!provider || typeof provider.resolveRef !== 'function') {
        return { ok: false, reason: 'needs-provider', message: `No reference resolver registered for scope "${scope}".` }
      }
      const res = await provider.resolveRef(raw, auth, signal)
      if (!res?.ok) {
        return {
          ok: false,
          reason: res?.reason || 'not-found',
          message: res?.message || `Failed to resolve ${classified.kind} media reference.`,
        }
      }
      return normalizeProviderResult(scope, res)
    }

    if (
      classified.kind === null
      && raw.startsWith('@')
      && raw.includes('/')
      && !raw.startsWith('@inspiration/')
      && !raw.startsWith('@product/')
      && !raw.startsWith('@products/')
      && !raw.startsWith('@产品/')
      && !raw.startsWith('@materials/')
    ) {
      const assetProvider = providers.get('library-file')
      if (assetProvider && typeof assetProvider.resolveRef === 'function') {
        const res = await assetProvider.resolveRef(raw, auth, signal)
        if (res?.ok) return normalizeProviderResult('library-file', res)
        if (res && res.reason !== 'invalid-ref') {
          return {
            ok: false,
            reason: res.reason || 'not-found',
            message: res.message || 'Failed to resolve asset media reference.',
          }
        }
      }
    }

    const candidatePath = classified.kind === 'local-path' ? classified.localPath : raw
    let denial = null
    for (const [scope, provider] of providers.entries()) {
      if (typeof provider.resolvePath !== 'function') continue
      const res = await provider.resolvePath(candidatePath, auth, signal)
      if (res?.ok) {
        return normalizeProviderResult(scope, res)
      }
      if (res && ['path-denied', 'unsupported-media', 'access-denied'].includes(res.reason) && !denial) {
        denial = {
          ok: false,
          reason: res.reason,
          message: res.message || 'Access to managed media path was denied.',
          ...(classified.kind === 'local-path' ? { unwrappedPath: candidatePath } : {}),
        }
      }
    }
    if (denial) return denial
    if (classified.kind === 'local-path') {
      // Never report ok:true for unmanaged host paths; callers must apply their own allowlist/ACL.
      return {
        ok: false,
        reason: 'not-managed',
        unwrappedPath: candidatePath,
        message: 'local path is not managed by a registered media provider',
      }
    }
    return {
      ok: false,
      reason: 'not-managed',
      message: 'path is not managed by a registered media provider',
    }
  }

  return {
    registerProvider,
    hasProvider: (scope) => providers.has(scope),
    scopes: () => [...providers.keys()],
    validateHandle: validateMediaHandle,
    resolveReference,
    stat,
    open,
  }
}
