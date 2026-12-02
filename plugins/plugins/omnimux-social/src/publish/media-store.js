import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import { SocialError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp'])
const MAX_MEDIA_BYTES = 512 * 1024 * 1024

function inferKindAndMime(ext) {
  if (VIDEO_EXTS.has(ext)) {
    const mime = ext === '.mov' ? 'video/quicktime' : ext === '.webm' ? 'video/webm' : 'video/mp4'
    return { kind: 'video', mimeType: mime }
  }
  if (IMAGE_EXTS.has(ext)) {
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
    return { kind: 'image', mimeType: mime }
  }
  return null
}

function assertInsideRoot(rootReal, candidateReal) {
  const rel = relative(rootReal, candidateReal)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new SocialError('invalid-path', 'Resolved media object escapes sandboxed media directory')
  }
}

async function statIfExists(filePath) {
  try {
    return await lstat(filePath)
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return null
    }
    throw err
  }
}

/**
 * Content-addressed SHA-256 media staging store under `$DSH_HOME/omnimux/social/media/`.
 * Rejects path traversal / symlinks and writes the hashed bytes atomically without TOCTOU re-reads.
 *
 * @param {{ paths: { mediaDir: string } }} opts
 */
export function createMediaStore(opts) {
  const mediaDir = opts.paths.mediaDir
  const objectsDir = join(mediaDir, 'objects')
  const indexFile = join(mediaDir, 'index.json')

  async function readIndex() {
    const raw = await readJsonFile(indexFile, { version: 1, items: {} })
    return raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object'
      ? raw
      : { version: 1, items: {} }
  }

  async function stageMedia({ sourcePath, mimeType, kind } = {}) {
    const validatedInput = validateUserPath(sourcePath, { label: 'sourcePath', requireAbsolute: true })
    const stat = await statIfExists(validatedInput)
    if (!stat) {
      throw new SocialError('media-invalid', `Media file does not exist: ${validatedInput}`)
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new SocialError('media-invalid', 'Media source must be a regular non-symlink file')
    }
    if (stat.size <= 0 || stat.size > MAX_MEDIA_BYTES) {
      throw new SocialError('media-invalid', `Media file size (${stat.size} bytes) exceeds allowed bounds`)
    }

    const ext = extname(validatedInput).toLowerCase()
    const inferred = inferKindAndMime(ext)
    if (!inferred) {
      throw new SocialError('media-invalid', `Unsupported media extension "${ext}"`)
    }

    // Single atomic read -> hash -> temp write -> rename avoids hash-then-copy source-swap TOCTOU.
    const bytes = await readFile(validatedInput)
    if (bytes.length <= 0 || bytes.length > MAX_MEDIA_BYTES) {
      throw new SocialError('media-invalid', `Media file size (${bytes.length} bytes) exceeds allowed bounds`)
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await mkdir(objectsDir, { recursive: true, mode: 0o700 })
    const rootReal = await realpath(mediaDir)
    const targetPath = join(objectsDir, `${sha256}${ext}`)

    const existing = await statIfExists(targetPath)
    if (!existing) {
      const tmpTarget = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`
      try {
        await writeFile(tmpTarget, bytes, { mode: 0o600 })
        await rename(tmpTarget, targetPath)
      } catch (err) {
        try {
          await rm(tmpTarget, { force: true })
        } catch (rmErr) {
          if (!(rmErr && typeof rmErr === 'object' && 'code' in rmErr && rmErr.code === 'ENOENT')) {
            throw rmErr
          }
        }
        throw err
      }
    } else if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new SocialError('invalid-path', 'Existing media slot is not a regular file')
    }
    const targetReal = await realpath(targetPath)
    assertInsideRoot(rootReal, targetReal)

    const record = {
      sha256,
      ext,
      kind: kind === 'video' || kind === 'image' ? kind : inferred.kind,
      mimeType: typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : inferred.mimeType,
      bytes: bytes.length,
      objectPath: targetPath,
      stagedAt: new Date().toISOString(),
    }

    const index = await readIndex()
    index.items[sha256] = record
    await writeJsonFileAtomic(indexFile, index, 0o600)
    return record
  }

  async function inspectMedia(sha256) {
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256.trim())) {
      throw new SocialError('media-invalid', 'Invalid SHA-256 media digest')
    }
    const digest = sha256.trim().toLowerCase()
    const index = await readIndex()
    const entry = index.items[digest] || null
    if (!entry) throw new SocialError('not-found', `Staged media "${digest}" not found`)
    return entry
  }

  async function resolveMediaItems({ mediaHashes = [], mediaPaths = [] } = {}) {
    const out = []
    const seen = new Set()
    for (const p of Array.isArray(mediaPaths) ? mediaPaths : []) {
      const staged = await stageMedia({ sourcePath: p })
      if (!seen.has(staged.sha256)) {
        seen.add(staged.sha256)
        out.push(staged)
      }
    }
    for (const hash of Array.isArray(mediaHashes) ? mediaHashes : []) {
      const entry = await inspectMedia(hash)
      if (!seen.has(entry.sha256)) {
        seen.add(entry.sha256)
        out.push(entry)
      }
    }
    return out
  }

  async function listMedia() {
    const index = await readIndex()
    return Object.values(index.items)
  }

  return {
    stageMedia,
    inspectMedia,
    resolveMediaItems,
    listMedia,
  }
}
