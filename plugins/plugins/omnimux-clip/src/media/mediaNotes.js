/**
 * Content-addressed visual notes cache keyed by lowercase 64-char SHA-256
 * digest under `$DSH_HOME/omnimux/clip/notes/<ab>/<sha256>.json`.
 * Notes follow bytes rather than filenames so stale notes never survive file edits.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { assertInsideClipRoot, assertSha256, mediaNotePath } from '../paths.js'
import { mediaContentDigest, sha256Digest } from '../timeline/nativeProjectFields.js'

const MAX_SUMMARY_CHARS = 2000
const MAX_TAG_COUNT = 20
const MAX_TAG_CHARS = 40
const MAX_SHOT_COUNT = 50
const MAX_SHOT_LABEL_CHARS = 240
const VALID_QUALITIES = new Set(['good', 'ok', 'avoid'])

function cleanText(value, maxLen) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, ' ').trim().slice(0, maxLen)
}

function normalizeTags(rawTags) {
  if (rawTags === undefined) return []
  if (!Array.isArray(rawTags)) {
    throw new ClipDomainError('note-invalid', 'tags must be an array of short strings.')
  }
  if (rawTags.length > MAX_TAG_COUNT) {
    throw new ClipDomainError('note-invalid', `tags cannot exceed ${MAX_TAG_COUNT} items.`)
  }
  const seen = new Set()
  const out = []
  for (const raw of rawTags) {
    if (typeof raw !== 'string') {
      throw new ClipDomainError('note-invalid', 'Each tag must be a non-empty string.')
    }
    const cleaned = cleanText(raw, MAX_TAG_CHARS)
    if (!cleaned) throw new ClipDomainError('note-invalid', 'Each tag must be a non-empty string.')
    const key = cleaned.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(cleaned)
    }
  }
  return out
}

function normalizeShots(rawShots) {
  if (rawShots === undefined) return []
  if (!Array.isArray(rawShots)) {
    throw new ClipDomainError('note-invalid', 'shots must be an array.')
  }
  if (rawShots.length > MAX_SHOT_COUNT) {
    throw new ClipDomainError('note-invalid', `shots cannot exceed ${MAX_SHOT_COUNT} entries.`)
  }
  return rawShots.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ClipDomainError('note-invalid', `shots[${idx}] must be an object.`)
    }
    const fromSec = entry.fromSec
    const toSec = entry.toSec
    if (!Number.isFinite(fromSec) || fromSec < 0 || !Number.isFinite(toSec) || toSec < fromSec) {
      throw new ClipDomainError('note-invalid', `shots[${idx}] requires 0 <= fromSec <= toSec.`)
    }
    const label = cleanText(entry.label, MAX_SHOT_LABEL_CHARS)
    if (!label) {
      throw new ClipDomainError('note-invalid', `shots[${idx}].label is required.`)
    }
    const shot = {
      fromSec: Number(fromSec.toFixed(3)),
      toSec: Number(toSec.toFixed(3)),
      label,
    }
    if (entry.quality !== undefined) {
      if (typeof entry.quality !== 'string' || !VALID_QUALITIES.has(entry.quality)) {
        throw new ClipDomainError('note-invalid', `shots[${idx}].quality must be good, ok, or avoid.`)
      }
      shot.quality = entry.quality
    }
    return shot
  })
}

function sanitizeStoredNote(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(raw.sha256)) return null
  const summary = cleanText(raw.summary, MAX_SUMMARY_CHARS)
  if (!summary) return null
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map((t) => cleanText(t, MAX_TAG_CHARS)).filter(Boolean).slice(0, MAX_TAG_COUNT)
    : []
  const shots = Array.isArray(raw.shots)
    ? raw.shots
        .filter((s) => s && typeof s === 'object' && Number.isFinite(s.fromSec) && Number.isFinite(s.toSec) && s.toSec >= s.fromSec)
        .map((s) => ({
          fromSec: Number(s.fromSec),
          toSec: Number(s.toSec),
          label: cleanText(s.label, MAX_SHOT_LABEL_CHARS) || 'shot',
          ...(VALID_QUALITIES.has(s.quality) ? { quality: s.quality } : {}),
        }))
        .slice(0, MAX_SHOT_COUNT)
    : []
  const displayName = cleanText(raw.displayName, 160)
  return {
    sha256: raw.sha256,
    summary,
    tags,
    shots,
    ...(displayName ? { displayName } : {}),
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
  }
}

export function compactNoteProjection(note, { includeShots = false, maxShots = 20 } = {}) {
  if (!note) return undefined
  const out = {
    summary: note.summary,
    tags: note.tags,
    shotCount: note.shots.length,
    updatedAt: note.updatedAt,
  }
  if (includeShots && note.shots.length > 0) {
    out.shots = note.shots.slice(0, maxShots)
    if (note.shots.length > maxShots) out.shotsTruncated = true
  }
  return out
}

export function createMediaNotesStore({ paths, now = () => Date.now() }) {
  const baseDir = paths.notesDir ?? `${paths.dir}/notes`

  async function get(digest) {
    const sha256 = assertSha256(digest)
    const file = mediaNotePath(paths, sha256)
    try {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      return sanitizeStoredNote(raw)
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      console.warn('[omnimux-clip] Unreadable media note record:', sha256, error?.message ?? error)
      return null
    }
  }

  async function set(digest, input) {
    const sha256 = assertSha256(digest)
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ClipDomainError('note-invalid', 'Note payload must be an object.')
    }
    const summary = cleanText(input.summary, MAX_SUMMARY_CHARS)
    if (!summary) {
      throw new ClipDomainError('note-invalid', 'summary is required.')
    }
    const tags = normalizeTags(input.tags)
    const shots = normalizeShots(input.shots)
    const displayName = cleanText(input.displayName, 160)
    const file = mediaNotePath(paths, sha256)
    const existing = await get(sha256)
    const stamp = now()
    const record = {
      version: 1,
      sha256,
      summary,
      tags,
      shots,
      ...(displayName ? { displayName } : existing?.displayName ? { displayName: existing.displayName } : {}),
      createdAt: existing?.createdAt || stamp,
      updatedAt: stamp,
    }
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const tmp = assertInsideClipRoot(baseDir, `${file}.${randomUUID()}.tmp`)
    try {
      await writeFile(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await rename(tmp, file)
    } finally {
      await rm(tmp, { force: true }).catch((err) => {
        console.warn('[omnimux-clip] Could not clean temp note file:', err?.message ?? err)
      })
    }
    const { version: _v, ...returned } = record
    return returned
  }

  async function remove(digest) {
    const sha256 = assertSha256(digest)
    const file = mediaNotePath(paths, sha256)
    try {
      await rm(file, { force: false })
      return { sha256, deleted: true }
    } catch (error) {
      if (error?.code === 'ENOENT') return { sha256, deleted: false }
      throw error
    }
  }

  async function list({ query, tag, limit = 50 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ClipDomainError('note-invalid', 'limit must be an integer between 1 and 200.')
    }
    const q = cleanText(query, 160).toLowerCase()
    const tagFilter = cleanText(tag, MAX_TAG_CHARS).toLowerCase()
    const notes = []
    let buckets = []
    try {
      buckets = await readdir(baseDir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return { count: 0, totalMatching: 0, notes: [] }
      throw error
    }
    for (const bucket of buckets) {
      if (!bucket.isDirectory() || !/^[0-9a-f]{2}$/.test(bucket.name)) continue
      const bucketDir = assertInsideClipRoot(baseDir, `${baseDir}/${bucket.name}`)
      let files = []
      try {
        files = await readdir(bucketDir, { withFileTypes: true })
      } catch (error) {
        console.warn('[omnimux-clip] Could not scan notes bucket:', bucket.name, error?.message ?? error)
        continue
      }
      for (const entry of files) {
        if (!entry.isFile() || !/^[0-9a-f]{64}\.json$/.test(entry.name)) continue
        try {
          const parsed = sanitizeStoredNote(JSON.parse(await readFile(`${bucketDir}/${entry.name}`, 'utf8')))
          if (!parsed) continue
          if (tagFilter && !parsed.tags.some((t) => t.toLowerCase() === tagFilter)) continue
          if (q) {
            const haystack = [
              parsed.summary,
              parsed.displayName ?? '',
              ...parsed.tags,
              ...parsed.shots.map((s) => s.label),
            ].join(' ').toLowerCase()
            if (!haystack.includes(q)) continue
          }
          notes.push(parsed)
        } catch (error) {
          console.warn('[omnimux-clip] Skipping unreadable note file:', entry.name, error?.message ?? error)
        }
      }
    }
    notes.sort((left, right) => right.updatedAt - left.updatedAt || left.sha256.localeCompare(right.sha256))
    return {
      count: Math.min(notes.length, limit),
      totalMatching: notes.length,
      notes: notes.slice(0, limit),
    }
  }

  function digestOfMediaItem(viewItem, rawItem) {
    const rawDigest = rawItem ? mediaContentDigest(rawItem) : undefined
    if (rawDigest) return rawDigest
    const direct = sha256Digest(viewItem?.omnimuxSource?.digest) ?? sha256Digest(viewItem?.omnimuxSource?.handle?.sha256)
    if (direct) return direct
    const version = viewItem?.omnimuxSource?.version
    if (typeof version === 'string' && version.startsWith('sha256:')) {
      return sha256Digest(version.slice('sha256:'.length))
    }
    return undefined
  }

  async function enrichMediaList(mediaList, rawMediaItems) {
    if (!Array.isArray(mediaList) || !mediaList.length) return mediaList
    const rawById = Array.isArray(rawMediaItems)
      ? new Map(rawMediaItems.filter((entry) => entry?.id).map((entry) => [entry.id, entry]))
      : null
    const out = []
    for (const item of mediaList) {
      const digest = digestOfMediaItem(item, rawById?.get(item?.id))
      if (!digest) {
        out.push(item)
        continue
      }
      const note = await get(digest)
      out.push(note ? { ...item, visualNote: compactNoteProjection(note) } : item)
    }
    return out
  }

  return { get, set, delete: remove, list, enrichMediaList }
}
