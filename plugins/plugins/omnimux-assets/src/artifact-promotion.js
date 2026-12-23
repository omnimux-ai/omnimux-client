import { basename, isAbsolute, resolve, sep } from 'node:path'
import { AssetsError } from './mappings.js'
import { NAME_MAX, clampUtf16Safe, sanitizePromotedAssetName } from './library.js'
import { openVerifiedSource, storagePath } from './import-sources.js'
import { extOf } from './scanner.js'

/**
 * Shared artifact promotion service used by both HTTP dispatcher routes and
 * Agent tools (`assets_create`) so validation, idempotency, FD-bound ingest,
 * collision suffixes, and `omnimux:assets:changed` events share one source.
 *
 * @param {{
 *   artifacts?: ReturnType<typeof import('./artifacts.js').createArtifactStore>,
 *   library?: ReturnType<typeof import('./library.js').createLibraryStore>,
 *   paths?: { dir?: string, artifactsDir?: string, trustedRoot?: string },
 *   onAssetChanged?: ((op: string, asset: any) => void) | null,
 * }} deps
 */
export function createArtifactPromoter(deps = {}) {
  const { artifacts, library, paths } = deps
  const onAssetChanged = typeof deps.onAssetChanged === 'function' ? deps.onAssetChanged : null
  const inFlightArtifactPromotions = new Map()
  const promotedArtifactFallback = new Map()

  const hasMaterializedFiles = (entry) => Array.isArray(entry?.files) && entry.files.length > 0

  /**
   * Look up an existing materialized library asset for `artifact:<artifactId>`.
   * Ignores empty 0-file legacy records so they never shadow valid copies.
   * @param {string} artifactId
   */
  function findPromotedArtifact(artifactId) {
    if (typeof library?.findBySource === 'function') {
      const found = library.findBySource(`artifact:${artifactId}`, { requireFiles: true })
      if (!found) return null
      const view = typeof library.getView === 'function' ? (library.getView(found.id) ?? found) : found
      return hasMaterializedFiles(view) ? view : null
    }
    const fallback = promotedArtifactFallback.get(artifactId) ?? null
    return hasMaterializedFiles(fallback) ? fallback : null
  }

  /**
   * Drop fallback tracking if a fallback-only library deletes the asset.
   * @param {string} removedId
   */
  function notifyAssetDeleted(removedId) {
    if (typeof library?.findBySource === 'function') return
    for (const [artId, entry] of promotedArtifactFallback.entries()) {
      if (entry?.id === removedId) promotedArtifactFallback.delete(artId)
    }
  }

  function withArtifactPromotionLock(artifactId, fn) {
    const prev = inFlightArtifactPromotions.get(artifactId) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const settled = run.then(() => undefined, () => undefined)
    inFlightArtifactPromotions.set(artifactId, settled)
    return run.finally(() => {
      if (inFlightArtifactPromotions.get(artifactId) === settled) {
        inFlightArtifactPromotions.delete(artifactId)
      }
    })
  }

  /**
   * Resolve, boundary-verify, and open a read-only FD pinned to the artifact's
   * exact verified inode so later copy cannot be tricked by path swaps.
   * @param {string} artifactId
   * @returns {Promise<{ real_path: string, original_name: string, file: import('node:fs/promises').FileHandle }>}
   */
  async function resolveAndOpenArtifactPromoteFile(artifactId) {
    const artifact = artifacts?.get?.(artifactId)
    if (!artifact) throw new AssetsError('artifact-not-found', 'artifact not found')
    const baseDir = paths?.dir ?? library?.paths?.dir
    const trustedRoot = paths?.trustedRoot ?? library?.paths?.trustedRoot ?? ''
    const artifactsRootDir = paths?.artifactsDir ?? (baseDir ? resolve(baseDir, 'artifacts') : '')
    const ref = typeof artifact.content_ref === 'string' ? artifact.content_ref.trim() : ''
    if (!baseDir || !artifactsRootDir || !ref) {
      throw new AssetsError('path-not-found', 'artifact file location is unavailable')
    }
    const baseLexical = resolve(baseDir)
    const rootLexical = resolve(artifactsRootDir)
    const lexical = resolve(baseLexical, ref)
    if (isAbsolute(ref) || ref.split(/[\\/]/).includes('..') || ref.includes('\0')
      || !lexical.startsWith(rootLexical + sep) || !rootLexical.startsWith(baseLexical + sep)
      || (trustedRoot && baseLexical !== resolve(trustedRoot) && !baseLexical.startsWith(resolve(trustedRoot) + sep))) {
      throw new AssetsError('path-denied', 'artifact path escapes managed storage')
    }
    const realPath = storagePath(lexical)
    const fileBase = basename(realPath)
    const ext = extOf(fileBase)
    const clampStem = (raw) => {
      const rawText = String(raw ?? '')
      const safeText = typeof rawText.toWellFormed === 'function' ? rawText.toWellFormed() : rawText
      const cleaned = safeText.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim()
      const stemSource = ext && cleaned.toLowerCase().endsWith(ext)
        ? cleaned.slice(0, -ext.length).replace(/[. ]+$/, '').trim()
        : cleaned
      let stem = ''
      let usedBytes = 0
      let usedChars = 0
      for (const ch of stemSource) {
        const chBytes = Buffer.byteLength(ch, 'utf8')
        if (usedChars + 1 > 60 || usedBytes + chBytes > 120) break
        stem += ch
        usedChars += 1
        usedBytes += chBytes
      }
      stem = stem.replace(/[. ]+$/, '').trim()
      return stem && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(stem) ? stem : ''
    }
    const safeStem = clampStem(artifact.title) || clampStem(fileBase) || 'artifact'
    const originalName = ext ? `${safeStem}${ext}` : safeStem
    return { real_path: realPath, original_name: originalName, file: await openVerifiedSource(lexical) }
  }

  /**
   * Idempotently promote `artifact_id` into the local asset library using an
   * FD-pinned copy and collision-safe naming, emitting `create` on new commit.
   *
   * @param {{ artifact_id?: unknown, name?: unknown, type?: unknown, description?: unknown, tags?: unknown }} body
   * @returns {Promise<{ asset: any, lrev: number, alreadyPromoted: boolean }>}
   */
  async function promoteArtifact(body = {}) {
    if (!library) throw new AssetsError('catalog-unavailable', 'local library is not available')
    if (typeof body.artifact_id !== 'string' || body.artifact_id.trim() === '') {
      throw new AssetsError('artifact-not-found', 'invalid artifact_id')
    }
    const artifactId = body.artifact_id.trim()
    return await withArtifactPromotionLock(artifactId, async () => {
      if (!artifacts?.get?.(artifactId)) {
        throw new AssetsError('artifact-not-found', 'artifact not found')
      }
      const existing = findPromotedArtifact(artifactId)
      if (existing) {
        return { asset: existing, lrev: library.revision(), alreadyPromoted: true }
      }
      const opened = await resolveAndOpenArtifactPromoteFile(artifactId)
      try {
        const artifactTitle = artifacts?.get?.(artifactId)?.title
        const baseName = sanitizePromotedAssetName(
          (typeof body.name === 'string' && body.name.trim()) ? body.name : artifactTitle,
          artifactId,
        )
        const description = clampUtf16Safe(
          typeof body.description === 'string' && body.description
            ? body.description
            : String((typeof body.name === 'string' && body.name) || artifactTitle || ''),
          4000,
        )
        const firstCodePoint = Array.from(baseName)[0] || 'a'
        const candidates = [baseName]
        for (let n = 2; n <= 20; n += 1) {
          const suffix = ` (${n})`
          const stem = clampUtf16Safe(baseName, Math.max(1, NAME_MAX - suffix.length)).trimEnd() || firstCodePoint
          candidates.push(`${stem}${suffix}`)
        }
        const safeTailId = clampUtf16Safe(Array.from(artifactId).slice(-6).join(''), 6) || 'art'
        const tail = `-${safeTailId}`
        const fallbackStem = clampUtf16Safe(baseName, Math.max(1, NAME_MAX - tail.length)).trimEnd() || firstCodePoint
        candidates.push(`${fallbackStem}${tail}`)

        const verifiedFds = new Map([[opened.real_path, opened.file.fd]])
        let asset = null
        for (const candidateName of candidates) {
          try {
            asset = await library.add(
              {
                name: candidateName,
                type: body.type ?? 'custom',
                description,
                tags: body.tags,
                source: `artifact:${artifactId}`,
                files: [{ real_path: opened.real_path, original_name: opened.original_name }],
              },
              { requireExisting: true, requireFiles: true, verifiedFds },
            )
            break
          } catch (error) {
            if (error instanceof AssetsError && error.code === 'name-conflict') {
              continue
            }
            throw error
          }
        }
        if (!asset) {
          throw new AssetsError('name-conflict', 'an asset with this name already exists')
        }
        if (typeof library?.findBySource !== 'function') {
          promotedArtifactFallback.set(artifactId, asset)
        }
        if (onAssetChanged) onAssetChanged('create', asset)
        return { asset, lrev: library.revision(), alreadyPromoted: false }
      } finally {
        await opened.file.close()
      }
    })
  }

  return {
    findPromotedArtifact,
    promoteArtifact,
    notifyAssetDeleted,
  }
}
