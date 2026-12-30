import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs'
import { open as fsOpen } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { ClipDomainError, isClipRevision } from '../errors.js'
import { authorizeClipEditOperations } from '../media/authorizeToolMedia.js'
import { inspectStagedMedia, persistToClipVault, vaultBlobPath } from '../media/clipVault.js'
import { assertProjectId, ensureClipDirs } from '../paths.js'
import { projectEditResult } from '../timeline/editProjection.js'
import { mediaContentDigest, sourceProjection } from '../timeline/nativeProjectFields.js'
import {
  DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
  PERSISTENT_SHADOW_DRAFT_TTL_MS,
  computeProjectNetDiff,
  createShadowDraftManager,
  validateDraftOption,
} from '../timeline/shadowDraft.js'
import {
  clearShadowDraftRecords,
  deleteShadowDraftRecord,
  loadShadowDraftRecord,
  pruneProjectShadowDraftRecords,
  saveShadowDraftRecord,
} from '../timeline/shadowDraftPersistence.js'
import { resolveWorkflowBinding } from './command-broker.js'
import { resolveFfmpegBinAsync } from '../motion/ffmpegPipe.js'

const execFileAsync = promisify(execFile)
const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,127}$/
const LEDGER_TTL_MS = 10 * 60_000
const LEDGER_MAX_ENTRIES = 500
const MAX_RESOLVER_MATERIALIZE_BYTES = 256 * 1024 * 1024

function fingerprintRequest(parts) {
  const text = JSON.stringify(parts, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
  })
  return createHash('sha256').update(text).digest('hex')
}

function parsePngDimensions(buf) {
  if (buf.length < 24) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf.toString('ascii', 12, 16) === 'IHDR') {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }
  return null
}

function parseGifDimensions(buf) {
  if (buf.length < 10) return null
  const sig = buf.subarray(0, 6).toString('ascii')
  if (sig === 'GIF87a' || sig === 'GIF89a') {
    const width = buf.readUInt16LE(6)
    const height = buf.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
  }
  return null
}

function parseJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  let offset = 2
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue }
    const marker = buf[offset + 1]
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const len = buf.readUInt16BE(offset + 2)
    if (len < 2 || offset + 2 + len > buf.length) break
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      if (offset + 9 <= buf.length) {
        const height = buf.readUInt16BE(offset + 5)
        const width = buf.readUInt16BE(offset + 7)
        if (width > 0 && height > 0) return { width, height }
      }
      break
    }
    offset += 2 + len
  }
  return null
}

function parseWebpDimensions(buf) {
  if (buf.length < 30 || buf.subarray(0, 4).toString('ascii') !== 'RIFF'
    || buf.subarray(8, 12).toString('ascii') !== 'WEBP') return null
  const chunk = buf.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const b0 = buf[21]
    const b1 = buf[22]
    const b2 = buf[23]
    const b3 = buf[24]
    const width = 1 + (b0 | ((b1 & 0x3f) << 8))
    const height = 1 + (((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)))
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const width = buf.readUInt16LE(26) & 0x3fff
    const height = buf.readUInt16LE(28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function parseWavMetadata(buf) {
  if (buf.length < 44 || buf.subarray(0, 4).toString('ascii') !== 'RIFF'
    || buf.subarray(8, 12).toString('ascii') !== 'WAVE') return null
  let offset = 12
  let channels = 0
  let sampleRate = 0
  let byteRate = 0
  let bitsPerSample = 0
  let dataSize = 0
  while (offset + 8 <= buf.length) {
    const id = buf.subarray(offset, offset + 4).toString('ascii')
    const size = buf.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ' && body + 16 <= buf.length) {
      channels = buf.readUInt16LE(body + 2)
      sampleRate = buf.readUInt32LE(body + 4)
      byteRate = buf.readUInt32LE(body + 8)
      bitsPerSample = buf.readUInt16LE(body + 14)
    } else if (id === 'data') {
      dataSize = size
    }
    offset = body + size + (size % 2)
    if (byteRate > 0 && dataSize > 0) break
  }
  const effectiveByteRate = byteRate || (sampleRate * channels * (bitsPerSample / 8))
  if (!(effectiveByteRate > 0) || !(dataSize > 0)) return null
  return {
    duration: Number((dataSize / effectiveByteRate).toFixed(6)),
    sampleRate,
    channels,
    codec: 'pcm',
  }
}

function parseIsoBmffDuration(buf) {
  if (buf.length < 16 || buf.subarray(4, 8).toString('ascii') !== 'ftyp') return null
  let offset = 0
  while (offset + 8 <= buf.length) {
    const size32 = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const header = size32 === 1 ? 16 : 8
    const boxSize = size32 === 0 ? buf.length - offset : size32 === 1 && offset + 16 <= buf.length
      ? Number(buf.readBigUInt64BE(offset + 8)) : size32
    if (!(boxSize >= header) || offset + boxSize > buf.length) break
    if (type === 'moov') {
      let inner = offset + header
      const moovEnd = offset + boxSize
      while (inner + 8 <= moovEnd) {
        const innerSize = buf.readUInt32BE(inner)
        const innerType = buf.subarray(inner + 4, inner + 8).toString('ascii')
        if (!(innerSize >= 8) || inner + innerSize > moovEnd) break
        if (innerType === 'mvhd' && inner + 28 <= moovEnd) {
          const version = buf[inner + 8]
          if (version === 0 && inner + 28 <= moovEnd) {
            const timescale = buf.readUInt32BE(inner + 20)
            const units = buf.readUInt32BE(inner + 24)
            if (timescale > 0 && units > 0) return { duration: Number((units / timescale).toFixed(6)) }
          } else if (version === 1 && inner + 40 <= moovEnd) {
            const timescale = buf.readUInt32BE(inner + 28)
            const units = Number(buf.readBigUInt64BE(inner + 32))
            if (timescale > 0 && units > 0) return { duration: Number((units / timescale).toFixed(6)) }
          }
        }
        inner += innerSize
      }
    }
    offset += boxSize
  }
  return null
}

async function readHeadBytes(filePath, maxBytes = 1024 * 1024) {
  const fh = await fsOpen(filePath, 'r')
  try {
    const info = await fh.stat()
    const size = Math.min(Number(info.size), maxBytes)
    const buf = Buffer.allocUnsafe(size)
    let readTotal = 0
    while (readTotal < size) {
      const { bytesRead } = await fh.read(buf, readTotal, size - readTotal, readTotal)
      if (!bytesRead) break
      readTotal += bytesRead
    }
    return readTotal === size ? buf : buf.subarray(0, readTotal)
  } finally {
    await fh.close()
  }
}

async function probeWithFfprobe(filePath, signal, ffmpegResolver) {
  try {
    const resolved = await resolveFfmpegBinAsync({ signal, ffmpegResolver })
    if (resolved.missing || !resolved.ffprobe) return null
    const { stdout } = await execFileAsync(
      resolved.ffprobe,
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 5000, signal, maxBuffer: 1024 * 1024, windowsHide: true },
    )
    const parsed = JSON.parse(stdout)
    const streams = Array.isArray(parsed?.streams) ? parsed.streams : []
    const videoStream = streams.find((s) => s.codec_type === 'video')
    const audioStream = streams.find((s) => s.codec_type === 'audio')
    const rawDuration = Number(parsed?.format?.duration ?? videoStream?.duration ?? audioStream?.duration)
    let frameRate = 30
    if (typeof videoStream?.r_frame_rate === 'string' && videoStream.r_frame_rate.includes('/')) {
      const [num, den] = videoStream.r_frame_rate.split('/').map(Number)
      if (num > 0 && den > 0) frameRate = Number((num / den).toFixed(3))
    }
    return {
      duration: Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0,
      width: Number.isFinite(Number(videoStream?.width)) ? Number(videoStream.width) : 0,
      height: Number.isFinite(Number(videoStream?.height)) ? Number(videoStream.height) : 0,
      frameRate,
      codec: String(videoStream?.codec_name ?? audioStream?.codec_name ?? ''),
      sampleRate: Number.isFinite(Number(audioStream?.sample_rate)) ? Number(audioStream.sample_rate) : 0,
      channels: Number.isFinite(Number(audioStream?.channels)) ? Number(audioStream.channels) : 0,
      hasVideo: Boolean(videoStream),
      hasAudio: Boolean(audioStream),
    }
  } catch {
    return null
  }
}

async function probeLocalMediaMetadata({ filePath, mimeType, mediaType, signal, ffmpegResolver }) {
  const base = {
    duration: 0,
    width: 0,
    height: 0,
    frameRate: 30,
    codec: '',
    sampleRate: 0,
    channels: 0,
  }
  if (!filePath) return base
  if (signal?.aborted) throw signal.reason

  const head = await readHeadBytes(filePath, mimeType === 'video/mp4' || mimeType === 'video/quicktime' ? 8 * 1024 * 1024 : 512 * 1024)
  if (signal?.aborted) throw signal.reason
  if (mediaType === 'image') {
    const dims = parsePngDimensions(head)
      ?? parseJpegDimensions(head)
      ?? parseGifDimensions(head)
      ?? parseWebpDimensions(head)
    if (dims) return { ...base, ...dims }
    const probed = await probeWithFfprobe(filePath, signal, ffmpegResolver)
    return probed ? { ...base, width: probed.width, height: probed.height, codec: probed.codec } : base
  }

  if (mimeType === 'audio/wav' || mimeType === 'audio/x-wav') {
    const wav = parseWavMetadata(head)
    if (wav) return { ...base, ...wav }
  }
  if (mimeType === 'video/mp4' || mimeType === 'video/quicktime' || mimeType === 'audio/mp4') {
    const iso = parseIsoBmffDuration(head)
    if (iso && iso.duration > 0) {
      const probed = await probeWithFfprobe(filePath, signal, ffmpegResolver)
      return probed && probed.duration > 0 ? { ...base, ...probed } : { ...base, ...iso }
    }
  }
  const probed = await probeWithFfprobe(filePath, signal, ffmpegResolver)
  return probed ? { ...base, ...probed } : base
}

function explicitOperationDuration(op) {
  const durationSec = typeof op.durationSec === 'number' && Number.isFinite(op.durationSec) && op.durationSec > 0 ? op.durationSec : 0
  const sourceInSec = typeof op.sourceInSec === 'number' && Number.isFinite(op.sourceInSec) && op.sourceInSec >= 0 ? op.sourceInSec : 0
  const sourceOutSec = typeof op.sourceOutSec === 'number' && Number.isFinite(op.sourceOutSec) && op.sourceOutSec > sourceInSec ? op.sourceOutSec : 0
  const speed = typeof op.speed === 'number' && Number.isFinite(op.speed) && op.speed > 0 ? op.speed : 1
  return Math.max(sourceOutSec, durationSec ? sourceInSec + durationSec * speed : 0)
}

function inferMediaType(explicitType, mimeType) {
  if (explicitType === 'video' || explicitType === 'audio' || explicitType === 'image') return explicitType
  if (typeof mimeType === 'string') {
    if (mimeType.startsWith('image/')) return 'image'
    if (mimeType.startsWith('audio/')) return 'audio'
    if (mimeType.startsWith('video/')) return 'video'
  }
  return 'video'
}

function clampTracksForRelinkedMedia(tracks, mediaId, maxDuration, adjusted) {
  let tracksChanged = false
  const nextTracks = tracks.map((track) => {
    let clipsChanged = false
    const nextClips = track.clips.map((clip) => {
      if (clip.mediaId !== mediaId) return clip
      const prevIn = Number.isFinite(clip.inPoint) ? clip.inPoint : 0
      const prevOut = Number.isFinite(clip.outPoint) ? clip.outPoint : maxDuration
      if (prevOut <= maxDuration + 1e-6 && prevIn < maxDuration) return clip
      const clampedOut = Math.min(prevOut, maxDuration)
      const clampedIn = Math.min(prevIn, Math.max(0, clampedOut - 0.01))
      const sourceSpan = Math.max(0.01, clampedOut - clampedIn)
      const speed = Number.isFinite(clip.speed) && clip.speed > 0 ? clip.speed : 1
      const clampedDuration = Math.min(clip.duration, sourceSpan / speed)
      clipsChanged = true
      adjusted.push({
        clipId: clip.id,
        trackId: track.id,
        previousOutSec: prevOut,
        outSec: clampedOut,
        previousDurationSec: clip.duration,
        durationSec: clampedDuration,
      })
      return { ...clip, inPoint: clampedIn, outPoint: clampedOut, duration: clampedDuration }
    })
    if (!clipsChanged) return track
    tracksChanged = true
    return { ...track, clips: nextClips }
  })
  return tracksChanged ? nextTracks : tracks
}

async function stageWorkspaceFileSecure(localPath, stagedTmp, signal) {
  const readFlags = nodeFs.constants.O_RDONLY | (nodeFs.constants.O_NOFOLLOW ?? 0)
  const writeFlags = nodeFs.constants.O_WRONLY | nodeFs.constants.O_CREAT | nodeFs.constants.O_EXCL | (nodeFs.constants.O_NOFOLLOW ?? 0)
  let srcFh
  let dstFh
  try {
    srcFh = await fsOpen(localPath, readFlags)
    const srcStat = await srcFh.stat()
    if (!srcStat.isFile()) {
      throw ClipDomainError.pathDenied('Access to the requested workspace media was denied.')
    }
    dstFh = await fsOpen(stagedTmp, writeFlags, 0o600)
    const buf = Buffer.allocUnsafe(256 * 1024)
    let pos = 0
    for (;;) {
      if (signal?.aborted) throw signal.reason
      const { bytesRead } = await srcFh.read(buf, 0, buf.length, pos)
      if (!bytesRead) break
      let written = 0
      while (written < bytesRead) {
        if (signal?.aborted) throw signal.reason
        const res = await dstFh.write(buf, written, bytesRead - written, pos + written)
        written += res.bytesWritten
      }
      pos += bytesRead
    }
  } catch (error) {
    if (error instanceof ClipDomainError || (signal?.aborted && error === signal.reason)) throw error
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
      throw ClipDomainError.mediaMissing('The requested workspace media file was not found.')
    }
    if (error?.code === 'ELOOP' || error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EISDIR') {
      throw ClipDomainError.pathDenied('Access to the requested workspace media was denied.')
    }
    throw ClipDomainError.pathDenied('Failed to read the requested workspace media file.')
  } finally {
    await srcFh?.close().catch(() => {})
    await dstFh?.close().catch(() => {})
  }
}

async function writeChunkWithBackpressure(ws, chunk, waitError, signal) {
  if (signal?.aborted) throw signal.reason
  if (ws.write(chunk)) return
  let onDrain
  let onAbort
  try {
    await Promise.race([
      waitError,
      new Promise((resolve) => {
        onDrain = resolve
        ws.once('drain', onDrain)
      }),
      ...(signal
        ? [new Promise((_resolve, reject) => {
            onAbort = () => reject(signal.reason)
            if (signal.aborted) onAbort()
            else signal.addEventListener('abort', onAbort, { once: true })
          })]
        : []),
    ])
  } finally {
    if (onDrain) ws.off('drain', onDrain)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
  }
}

function collectChangedMediaItems(beforeProject, afterProject) {
  const previousDigests = new Map()
  for (const item of beforeProject?.mediaLibrary?.items ?? []) {
    if (!item || typeof item.id !== 'string' || item.isPlaceholder === true) continue
    previousDigests.set(item.id, mediaContentDigest(item))
  }
  const changed = []
  for (const item of afterProject?.mediaLibrary?.items ?? []) {
    if (!item || typeof item.id !== 'string' || item.isPlaceholder === true || item.missing === true) continue
    const digest = mediaContentDigest(item)
    if (!digest) continue
    if (!previousDigests.has(item.id) || previousDigests.get(item.id) !== digest) {
      changed.push({
        mediaId: item.id,
        sha256: digest,
        displayName: item.name,
        mimeType: item.sourceFile?.type,
      })
    }
  }
  return changed
}

/**
 * Create the Host headless `clip_edit` runner that mutates canonical
 * `projectStore` envelopes directly using OpenReel's core ActionExecutor
 * whenever no visible editor holds an active lease on the target project.
 */
export function createHeadlessEditRunner({
  store,
  hasLiveLease,
  getWorkflowClip,
  getMediaResolver,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  getFfmpegResolver,
  mediaTransfers,
  onMediaImported,
  maxProbeBytes = MAX_RESOLVER_MATERIALIZE_BYTES,
  now = Date.now,
}) {
  const ledger = new Map()
  const projectQueues = new Map()
  const shadowDrafts = createShadowDraftManager({ ttlMs: PERSISTENT_SHADOW_DRAFT_TTL_MS, maxDrafts: 32, now })

  function draftExpiresAt(updatedAt) {
    return Math.trunc(updatedAt) + PERSISTENT_SHADOW_DRAFT_TTL_MS
  }

  async function getOrHydrateDraft(projectId, draftId, { sessionKey, sessionId, expectedRevision, touch = false }) {
    try {
      return {
        entry: shadowDrafts.get(draftId, { projectId, sessionKey, touch }),
        hydratedFromDisk: false,
      }
    } catch (error) {
      if (!(error instanceof ClipDomainError) || error.code !== 'DRAFT_NOT_FOUND') throw error
      if (shadowDrafts.has(draftId)) throw error
      const record = await loadShadowDraftRecord(store.paths, projectId, draftId, {
        ttlMs: PERSISTENT_SHADOW_DRAFT_TTL_MS,
        now,
      })
      if (hasLiveLease?.(projectId, sessionId)) {
        throw ClipDomainError.revisionConflict(
          expectedRevision ?? 0,
          'A live Clip editor is active for this project. Re-read with clip_get and retry.',
          0,
        )
      }
      if (!record) {
        throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft was not found or has expired.', { draftId })
      }
      if (record.sessionKey !== sessionKey) {
        throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft does not belong to this session.', { draftId })
      }
      const hydrated = shadowDrafts.hydrate(record)
      if (!hydrated) {
        throw new ClipDomainError('DRAFT_NOT_FOUND', 'The shadow draft was not found or has expired.', { draftId })
      }
      return { entry: hydrated, hydratedFromDisk: true }
    }
  }

  function sweepLedger() {
    const current = now()
    for (const entry of ledger.values()) {
      if (!entry.pending && !entry.expired && entry.expiresAt <= current) {
        entry.expired = true
        delete entry.result
      }
    }
    while (ledger.size > LEDGER_MAX_ENTRIES) {
      let evicted = false
      for (const [key, entry] of ledger) {
        if (!entry.pending) {
          ledger.delete(key)
          evicted = true
          break
        }
      }
      if (!evicted) break
    }
  }

  function withProjectQueue(projectId, task) {
    const previous = projectQueues.get(projectId) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(task)
    const cleanup = next.catch(() => {}).finally(() => {
      if (projectQueues.get(projectId) === cleanup) projectQueues.delete(projectId)
    })
    projectQueues.set(projectId, cleanup)
    return next
  }

  async function resolveAndStageSource(op, { envelope, sessionId, signal }) {
    ensureClipDirs(store.paths)
    const resolver = getMediaResolver?.()

    if (typeof op.sourceUrl === 'string' && op.sourceUrl.startsWith('/omnimux-workflow/api/local-file?')) {
      const localPath = new URL(op.sourceUrl, 'http://localhost').searchParams.get('path')
      if (!localPath) throw ClipDomainError.pathDenied('Missing verified local workspace path.')
      const rawName = (typeof op.name === 'string' && op.name.trim()) || basename(localPath) || 'media'
      const safeBase = rawName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'media'
      const stagedTmp = join(store.paths.tmpDir, `headless-stage-${randomUUID()}-${safeBase}`)
      let persisted
      try {
        await stageWorkspaceFileSecure(localPath, stagedTmp, signal)
        const inspected = await inspectStagedMedia({
          paths: store.paths,
          tempPath: stagedTmp,
          fileName: rawName,
          signal,
        })
        persisted = await persistToClipVault({
          paths: store.paths,
          stagedPath: inspected.stagedPath,
          sha256: inspected.sha256,
          size: inspected.size,
          mimeType: inspected.mimeType,
          signal,
        })
      } finally {
        nodeFs.rmSync(stagedTmp, { force: true })
      }
      const vaultPath = vaultBlobPath(store.paths, persisted.sha256)
      const mediaType = inferMediaType(op.mediaType, persisted.mimeType)
      const metadata = await probeLocalMediaMetadata({ filePath: vaultPath, mimeType: persisted.mimeType, mediaType, signal, ffmpegResolver: getFfmpegResolver?.() })
      const derivedDuration = metadata.duration > 0 ? metadata.duration : explicitOperationDuration(op)
      return {
        sourceId: `vault:${persisted.sha256}`,
        digest: persisted.sha256,
        mimeType: persisted.mimeType,
        size: persisted.size,
        displayName: (typeof op.name === 'string' && op.name.trim()) || basename(localPath) || rawName,
        mediaType,
        handle: persisted.handle,
        metadata: { ...metadata, duration: derivedDuration, fileSize: persisted.size },
      }
    }

    const resolved = op.resolvedMedia
    if (!resolved?.handle || !resolved.sha256) {
      throw ClipDomainError.pathDenied('The media reference was not verified by the Host.')
    }

    let probePath = resolved.handle.scope === 'clip-vault'
      ? vaultBlobPath(store.paths, resolved.sha256)
      : undefined
    let tempProbeFile
    let resolvedSize = resolved.handle.size ?? 0
    if (!probePath && resolver && typeof resolver.open === 'function') {
      try {
        const opened = await resolver.open(
          resolved.handle,
          { sessionId, projectBinding: envelope.binding },
          signal,
        )
        const withinDeclaredSize = !Number.isFinite(opened?.size) || opened.size <= maxProbeBytes
        if (opened && typeof opened.openRange === 'function' && withinDeclaredSize) {
          tempProbeFile = join(store.paths.tmpDir, `headless-probe-${randomUUID()}.bin`)
          const ws = nodeFs.createWriteStream(tempProbeFile, { flags: 'wx', mode: 0o600 })
          const waitError = new Promise((_resolve, reject) => {
            ws.once('error', reject)
          })
          // Keep waitError observed even when the write loop finishes cleanly.
          waitError.catch(() => {})
          let bytes = 0
          let truncated = false
          try {
            for await (const chunk of opened.openRange(0, undefined, signal)) {
              if (signal?.aborted) throw signal.reason
              bytes += chunk.length
              if (bytes > maxProbeBytes) {
                truncated = true
                break
              }
              await writeChunkWithBackpressure(ws, chunk, waitError, signal)
            }
            if (truncated) {
              ws.destroy()
            } else {
              await Promise.race([
                waitError,
                new Promise((resolve) => ws.end(resolve)),
              ])
              resolvedSize = bytes || resolvedSize
              probePath = tempProbeFile
            }
          } catch (error) {
            ws.destroy()
            if (signal?.aborted || error === signal?.reason) throw error
          }
        }
      } catch (error) {
        if (signal?.aborted || error === signal?.reason) throw error
        // Metadata probing best-effort falls back to explicit timing parameters below.
      }
    }

    let metadata
    try {
      const mediaType = inferMediaType(op.mediaType, resolved.mimeType)
      metadata = await probeLocalMediaMetadata({ filePath: probePath, mimeType: resolved.mimeType, mediaType, signal, ffmpegResolver: getFfmpegResolver?.() })
      const derivedDuration = metadata.duration > 0 ? metadata.duration : explicitOperationDuration(op)
      return {
        sourceId: resolved.sourceId,
        digest: resolved.sha256,
        mimeType: resolved.mimeType || `${mediaType}/mp4`,
        size: resolvedSize,
        displayName: (typeof op.name === 'string' && op.name.trim()) || resolved.name || resolved.sourceId,
        mediaType,
        handle: resolved.handle,
        metadata: { ...metadata, duration: derivedDuration, fileSize: resolvedSize },
      }
    } finally {
      if (tempProbeFile) nodeFs.rmSync(tempProbeFile, { force: true })
    }
  }

  function assertEnvelopeAccess(envelope, activeSessionId) {
    if (hasLiveLease?.(envelope.projectId, activeSessionId)) {
      throw ClipDomainError.revisionConflict(
        envelope.revision,
        'A live Clip editor is active for this project. Re-read with clip_get and retry.',
        0,
      )
    }
    if (envelope.binding) {
      if (typeof activeSessionId !== 'string' || !activeSessionId || activeSessionId === 'default') {
        throw new ClipDomainError('SESSION_REQUIRED', 'This Clip operation requires a trusted tool conversation.')
      }
      resolveWorkflowBinding(getWorkflowClip?.(), envelope.binding, activeSessionId)
    }
  }

  async function runHeadlessEdit(args, { sessionId, session, cwd, signal } = {}) {
    if (signal?.aborted) throw signal.reason
    sweepLedger()

    const requestId = args.requestId ?? randomUUID()
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) {
      throw ClipDomainError.invalidJson('requestId is not a valid Clip request ID.')
    }
    const projectId = assertProjectId(args.projectId)
    const sessionKey = sessionId ?? 'anonymous'
    const draftOption = validateDraftOption(args.draft, {
      operations: args.operations,
      validateOnly: args.validateOnly === true,
    })
    const opsList = Array.isArray(args.operations) ? args.operations : []
    const hash = fingerprintRequest([
      projectId,
      args.description,
      opsList,
      args.validateOnly === true,
      args.confirmDestructive === true,
      args.baseRevision,
      args.baseRevisionEpoch,
      draftOption,
    ])
    const existingEntry = ledger.get(requestId)
    if (existingEntry) {
      if (existingEntry.sessionKey !== sessionKey) {
        throw new ClipDomainError('REQUEST_NOT_FOUND', 'No Clip request in this conversation has that ID.')
      }
      if (existingEntry.hash !== hash) {
        throw new ClipDomainError('REQUEST_ID_CONFLICT', 'This request ID already identifies different parameters or a different target.', { requestId })
      }
      if (existingEntry.expired || (!existingEntry.pending && existingEntry.expiresAt <= now())) {
        existingEntry.expired = true
        delete existingEntry.result
        throw new ClipDomainError('REQUEST_EXPIRED', 'The original Clip result expired. The request was not reissued.', { requestId })
      }
      if (existingEntry.pending) {
        return structuredClone(await existingEntry.pending)
      }
      return structuredClone(existingEntry.result)
    }

    const pending = withProjectQueue(projectId, async () => {
      if (signal?.aborted) throw signal.reason
      const {
        NativeDraft,
        calculateProjectDuration,
        executeHeadlessNativeEdit,
        requireClearConfirmation,
      } = await import('../../lib/openreel-headless-edit.js')
      if (signal?.aborted) throw signal.reason
      const envelope = store.load(projectId)
      assertEnvelopeAccess(envelope, sessionId)
      const expectedRevision = args.baseRevision ?? envelope.revision
      if (!isClipRevision(expectedRevision) || expectedRevision !== envelope.revision
        || (args.baseRevisionEpoch !== undefined && args.baseRevisionEpoch !== 0)) {
        throw ClipDomainError.revisionConflict(
          envelope.revision,
          'The Clip version changed or has not been read. Read the target project with clip_get before continuing.',
          0,
        )
      }

      const command = {
        projectId: envelope.projectId,
        mode: envelope.binding ? 'canvas' : 'standalone',
        ...(envelope.binding ? { binding: envelope.binding } : {}),
      }

      const executeNativeBatch = async (targetProject, rawBatchArgs) => {
        const authorizedArgs = await authorizeClipEditOperations(rawBatchArgs, {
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
        })
        try {
          return await executeHeadlessNativeEdit(targetProject, authorizedArgs, {
            skipClearConfirmation: Boolean(draftOption),
            async stageHeadlessMedia(project, op) {
              const staged = await resolveAndStageSource(op, { envelope, sessionId, signal })
              const existing = project.mediaLibrary.items.find((item) => (
                item.omnimuxSource?.id === staged.sourceId
                && item.omnimuxSource?.version === `sha256:${staged.digest}`
              ))
              const requestedId = typeof op.mediaId === 'string' ? op.mediaId.trim() : undefined
              if (requestedId && project.mediaLibrary.items.some((item) => item.id === requestedId && item !== existing)) {
                throw ClipDomainError.invalidJson('mediaId is already used by a different source')
              }
              if (op.mediaType && existing && op.mediaType !== existing.type) {
                throw ClipDomainError.invalidJson('mediaType does not match the source')
              }
              if (existing && !existing.isPlaceholder && existing.missing === false) {
                return { item: existing, reused: true }
              }
              if ((op.type === 'add_clip' || op.placeOnTimeline !== false)
                && staged.mediaType !== 'image'
                && !(staged.metadata.duration > 0)) {
                throw new ClipDomainError(
                  'media-metadata-unavailable',
                  'Could not determine audio/video duration headlessly; provide durationSec/sourceOutSec or open the Clip editor.',
                )
              }
              const id = existing?.id ?? op.mediaId ?? randomUUID()
              const currentTime = now()
              const item = {
                ...existing,
                id,
                name: existing?.name ?? staged.displayName,
                type: staged.mediaType,
                metadata: staged.metadata,
                sourceFile: {
                  name: staged.displayName,
                  size: staged.size,
                  lastModified: currentTime,
                },
                omnimuxSource: {
                  id: staged.sourceId,
                  version: `sha256:${staged.digest}`,
                  digest: staged.digest,
                  handle: staged.handle,
                },
                sourceRef: {
                  kind: 'indexeddb',
                  key: id,
                  digest: staged.digest,
                },
                importedAt: existing?.importedAt ?? currentTime,
                missing: false,
                isPlaceholder: false,
              }
              return { item, reused: false }
            },
            async relinkHeadlessMedia(project, op) {
              const existing = project.mediaLibrary.items.find((item) => item.id === op.mediaId)
              if (!existing) throw ClipDomainError.mediaMissing(`The mediaId is not in this project: ${op.mediaId}`)
              const staged = await resolveAndStageSource({ ...op, name: existing.name }, { envelope, sessionId, signal })
              const oldDigest = mediaContentDigest(existing)
              const versionUpdated = Boolean(oldDigest && oldDigest !== staged.digest)
              if (versionUpdated && op.allowVersionUpdate !== true) {
                throw new ClipDomainError(
                  'media-version-mismatch',
                  'Relink target content differs from the existing media digest. Pass allowVersionUpdate=true to adopt the newer version.',
                )
              }
              if (staged.mediaType !== existing.type) {
                throw ClipDomainError.invalidJson(`Relink target media type (${staged.mediaType}) does not match existing item type (${existing.type})`)
              }
              const updatedItem = {
                ...existing,
                isPlaceholder: false,
                missing: false,
                sourceFile: {
                  name: staged.displayName,
                  size: staged.size,
                  lastModified: now(),
                },
                sourceRef: {
                  kind: 'indexeddb',
                  key: existing.id,
                  digest: staged.digest,
                },
                omnimuxSource: {
                  id: staged.sourceId,
                  version: `sha256:${staged.digest}`,
                  digest: staged.digest,
                  handle: staged.handle,
                },
                metadata: staged.metadata,
              }
              const adjustedClips = []
              const nextItems = project.mediaLibrary.items.map((item) => (item.id === existing.id ? updatedItem : item))
              let nextTimeline = project.timeline
              let nextSequences = project.sequences
              if (staged.mediaType !== 'image' && Number.isFinite(staged.metadata.duration) && staged.metadata.duration > 0) {
                const clampedTracks = clampTracksForRelinkedMedia(project.timeline.tracks, existing.id, staged.metadata.duration, adjustedClips)
                if (clampedTracks !== project.timeline.tracks) {
                  nextTimeline = { ...project.timeline, tracks: clampedTracks }
                }
                if (Array.isArray(project.sequences) && project.sequences.length > 0) {
                  let seqChanged = false
                  const mapped = project.sequences.map((seq) => {
                    const clamped = clampTracksForRelinkedMedia(seq.timeline.tracks, existing.id, staged.metadata.duration, adjustedClips)
                    if (clamped === seq.timeline.tracks) return seq
                    seqChanged = true
                    return { ...seq, timeline: { ...seq.timeline, tracks: clamped } }
                  })
                  if (seqChanged) nextSequences = mapped
                }
              }
              const nextProject = {
                ...project,
                mediaLibrary: { ...project.mediaLibrary, items: nextItems },
                timeline: nextTimeline,
                ...(nextSequences !== project.sequences ? { sequences: nextSequences } : {}),
              }
              const projected = sourceProjection(updatedItem.omnimuxSource)
              return {
                project: nextProject,
                result: {
                  mediaId: existing.id,
                  relinked: true,
                  versionUpdated,
                  clampedClipCount: adjustedClips.length,
                  ...(adjustedClips.length ? { adjustedClips } : {}),
                  ...(projected ? { omnimuxSource: projected } : {}),
                  ...(updatedItem.omnimuxSource?.handle?.scope ? { scope: updatedItem.omnimuxSource.handle.scope } : {}),
                },
              }
            },
          })
        } catch (error) {
          if (signal?.aborted) throw signal.reason
          if (!(error instanceof ClipDomainError) && typeof error?.code === 'string') {
            throw new ClipDomainError(error.code, error.message, error.details)
          }
          throw error
        }
      }

      if (!draftOption) {
        const executed = await executeNativeBatch(envelope.project, args)
        const results = executed.results.map(projectEditResult)
        if (executed.validateOnly) {
          return {
            requestId,
            projectId: envelope.projectId,
            mode: command.mode,
            description: executed.description,
            durationSec: executed.durationSec,
            revision: envelope.revision,
            revisionEpoch: 0,
            undoStep: false,
            persisted: false,
            synchronized: false,
            executionMode: 'headless',
            validateOnly: true,
            results,
          }
        }
        if (signal?.aborted) throw signal.reason
        if (hasLiveLease?.(projectId, sessionId)) {
          throw ClipDomainError.revisionConflict(
            envelope.revision,
            'A live Clip editor opened while the headless edit was in progress. Re-read with clip_get and retry.',
            0,
          )
        }
        const saved = store.save(envelope.projectId, executed.project, {
          expectedRevision: envelope.revision,
          binding: envelope.binding,
        })
        if (typeof onMediaImported === 'function') {
          for (const item of collectChangedMediaItems(envelope.project, executed.project)) {
            try {
              onMediaImported({ projectId: envelope.projectId, ...item, sessionId })
            } catch (error) {
              console.warn('[omnimux-clip] headless onMediaImported notification warning:', error?.message ?? String(error))
            }
          }
        }
        if (envelope.binding) {
          try {
            getWorkflowClip?.()?.saveDraft?.({ ...envelope.binding, revision: saved.revision })
          } catch (error) {
            console.warn('[omnimux-clip] headless saveDraft notification warning:', error?.message ?? String(error))
          }
        }
        return {
          requestId,
          projectId: envelope.projectId,
          mode: command.mode,
          description: executed.description,
          durationSec: executed.durationSec,
          revision: saved.revision,
          revisionEpoch: 0,
          undoStep: false,
          persisted: true,
          synchronized: true,
          executionMode: 'headless',
          validateOnly: false,
          results,
        }
      }

      if (draftOption.action === 'discard') {
        await getOrHydrateDraft(envelope.projectId, draftOption.draftId, {
          sessionKey,
          sessionId,
          expectedRevision: envelope.revision,
          touch: false,
        })
        const discarded = shadowDrafts.discard(draftOption.draftId, { projectId: envelope.projectId, sessionKey })
        await deleteShadowDraftRecord(store.paths, envelope.projectId, draftOption.draftId)
        const netDiff = computeProjectNetDiff(discarded.baseProject, discarded.workingProject)
        return {
          requestId,
          projectId: envelope.projectId,
          mode: command.mode,
          description: args.description,
          durationSec: calculateProjectDuration(envelope.project),
          revision: envelope.revision,
          revisionEpoch: 0,
          undoStep: false,
          persisted: false,
          synchronized: false,
          executionMode: 'headless',
          validateOnly: false,
          results: [],
          draft: {
            draftId: discarded.draftId,
            action: 'discard',
            status: 'discarded',
            baseRevision: discarded.baseRevision,
            stagedBatchCount: discarded.stagedBatchCount,
            stagedOperationCount: discarded.stagedOperationCount,
            netDiff,
          },
        }
      }

      const assertHeadlessDraftRevision = (entry) => {
        if (entry.baseRevision !== envelope.revision) {
          throw ClipDomainError.revisionConflict(
            envelope.revision,
            'The Clip version changed after this shadow draft was opened. Read the target project with clip_get and stage a new draft.',
            0,
          )
        }
      }

      if (draftOption.action === 'inspect') {
        const { entry } = await getOrHydrateDraft(envelope.projectId, draftOption.draftId, {
          sessionKey,
          sessionId,
          expectedRevision: envelope.revision,
          touch: false,
        })
        assertHeadlessDraftRevision(entry)
        entry.updatedAt = now()
        await saveShadowDraftRecord(store.paths, entry)
        try {
          await pruneProjectShadowDraftRecords(store.paths, envelope.projectId, {
            ttlMs: PERSISTENT_SHADOW_DRAFT_TTL_MS,
            maxPerProject: DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
            now,
            keepDraftId: entry.draftId,
          })
        } catch (error) {
          console.warn('[omnimux-clip] shadow draft prune warning:', error?.message ?? String(error))
        }
        const netDiff = computeProjectNetDiff(entry.baseProject, entry.workingProject)
        return {
          requestId,
          projectId: envelope.projectId,
          mode: command.mode,
          description: args.description,
          durationSec: calculateProjectDuration(entry.workingProject),
          revision: envelope.revision,
          revisionEpoch: 0,
          undoStep: false,
          persisted: false,
          synchronized: false,
          executionMode: 'headless',
          validateOnly: false,
          results: [],
          draft: {
            draftId: entry.draftId,
            action: 'inspect',
            status: 'open',
            baseRevision: entry.baseRevision,
            stagedBatchCount: entry.stagedBatchCount,
            stagedOperationCount: entry.stagedOperationCount,
            expiresAt: draftExpiresAt(entry.updatedAt),
            netDiff,
          },
        }
      }

      if (draftOption.action === 'stage') {
        const existing = draftOption.draftId
          ? (await getOrHydrateDraft(envelope.projectId, draftOption.draftId, {
              sessionKey,
              sessionId,
              expectedRevision: envelope.revision,
              touch: false,
            })).entry
          : null
        if (existing) assertHeadlessDraftRevision(existing)
        const baseProject = existing ? existing.baseProject : envelope.project
        const workingBase = existing ? existing.workingProject : envelope.project
        const effectiveDestructive = args.confirmDestructive === true || Boolean(existing?.confirmDestructive)
        const executed = await executeNativeBatch(workingBase, {
          ...args,
          confirmDestructive: effectiveDestructive,
        })
        requireClearConfirmation(baseProject, new NativeDraft(executed.project, effectiveDestructive, true))
        const results = executed.results.map(projectEditResult)
        const netDiff = computeProjectNetDiff(baseProject, executed.project)
        if (executed.validateOnly) {
          return {
            requestId,
            projectId: envelope.projectId,
            mode: command.mode,
            description: executed.description,
            durationSec: executed.durationSec,
            revision: envelope.revision,
            revisionEpoch: 0,
            undoStep: false,
            persisted: false,
            synchronized: false,
            executionMode: 'headless',
            validateOnly: true,
            results,
            draft: {
              draftId: existing ? existing.draftId : null,
              action: 'stage',
              status: 'preview',
              baseRevision: existing ? existing.baseRevision : envelope.revision,
              stagedBatchCount: (existing ? existing.stagedBatchCount : 0) + 1,
              stagedOperationCount: (existing ? existing.stagedOperationCount : 0) + opsList.length,
              expiresAt: draftExpiresAt(existing ? existing.updatedAt : now()),
              netDiff,
            },
          }
        }
        const previousSnapshot = existing ? {
          ...existing,
          baseProject: structuredClone(existing.baseProject),
          workingProject: structuredClone(existing.workingProject),
          descriptions: [...existing.descriptions],
        } : null
        const activeEntry = existing ?? shadowDrafts.open({
          projectId: envelope.projectId,
          sessionKey,
          baseRevision: envelope.revision,
          baseRevisionEpoch: 0,
          baseProject: envelope.project,
          workingProject: envelope.project,
        })
        const updated = shadowDrafts.update(activeEntry.draftId, {
          workingProject: executed.project,
          operationCount: opsList.length,
          description: executed.description,
          confirmDestructive: effectiveDestructive,
        })
        try {
          await saveShadowDraftRecord(store.paths, updated)
        } catch (error) {
          if (previousSnapshot) {
            shadowDrafts.hydrate(previousSnapshot)
          } else if (shadowDrafts.has(activeEntry.draftId)) {
            try {
              shadowDrafts.discard(activeEntry.draftId, { projectId: envelope.projectId, sessionKey })
            } catch (rollbackError) {
              console.warn('[omnimux-clip] shadow draft rollback warning:', rollbackError?.message ?? String(rollbackError))
            }
          }
          throw error
        }
        try {
          await pruneProjectShadowDraftRecords(store.paths, envelope.projectId, {
            ttlMs: PERSISTENT_SHADOW_DRAFT_TTL_MS,
            maxPerProject: DEFAULT_PERSISTENT_SHADOW_DRAFT_MAX_PER_PROJECT,
            now,
            keepDraftId: updated.draftId,
          })
        } catch (error) {
          console.warn('[omnimux-clip] shadow draft prune warning:', error?.message ?? String(error))
        }
        return {
          requestId,
          projectId: envelope.projectId,
          mode: command.mode,
          description: executed.description,
          durationSec: executed.durationSec,
          revision: envelope.revision,
          revisionEpoch: 0,
          undoStep: false,
          persisted: false,
          synchronized: false,
          executionMode: 'headless',
          validateOnly: false,
          results,
          draft: {
            draftId: updated.draftId,
            action: 'stage',
            status: 'open',
            baseRevision: updated.baseRevision,
            stagedBatchCount: updated.stagedBatchCount,
            stagedOperationCount: updated.stagedOperationCount,
            expiresAt: draftExpiresAt(updated.updatedAt),
            netDiff,
          },
        }
      }

      // draftOption.action === 'commit'
      const { entry } = await getOrHydrateDraft(envelope.projectId, draftOption.draftId, {
        sessionKey,
        sessionId,
        expectedRevision: envelope.revision,
        touch: false,
      })
      assertHeadlessDraftRevision(entry)
      const effectiveDestructive = args.confirmDestructive === true || entry.confirmDestructive
      let finalProject = structuredClone(entry.workingProject)
      let results = []
      let description = args.description
      let durationSec = calculateProjectDuration(finalProject)
      if (opsList.length > 0) {
        const executed = await executeNativeBatch(entry.workingProject, {
          ...args,
          confirmDestructive: effectiveDestructive,
        })
        finalProject = executed.project
        results = executed.results.map(projectEditResult)
        description = executed.description
        durationSec = executed.durationSec
      }
      requireClearConfirmation(entry.baseProject, new NativeDraft(finalProject, effectiveDestructive, true))
      const netDiff = computeProjectNetDiff(entry.baseProject, finalProject)
      const stagedBatchCount = entry.stagedBatchCount + (opsList.length > 0 ? 1 : 0)
      const stagedOperationCount = entry.stagedOperationCount + opsList.length

      if (args.validateOnly === true) {
        return {
          requestId,
          projectId: envelope.projectId,
          mode: command.mode,
          description,
          durationSec,
          revision: envelope.revision,
          revisionEpoch: 0,
          undoStep: false,
          persisted: false,
          synchronized: false,
          executionMode: 'headless',
          validateOnly: true,
          compactedNoop: netDiff.isNoop,
          compactedIntoSingleUndo: !netDiff.isNoop,
          results,
          draft: {
            draftId: entry.draftId,
            action: 'commit',
            status: 'preview',
            baseRevision: entry.baseRevision,
            stagedBatchCount,
            stagedOperationCount,
            expiresAt: draftExpiresAt(entry.updatedAt),
            netDiff,
          },
        }
      }

      if (netDiff.isNoop) {
        shadowDrafts.discard(entry.draftId, { projectId: envelope.projectId, sessionKey })
        await deleteShadowDraftRecord(store.paths, envelope.projectId, entry.draftId)
        return {
          requestId,
          projectId: envelope.projectId,
          mode: command.mode,
          description,
          durationSec,
          revision: envelope.revision,
          revisionEpoch: 0,
          undoStep: false,
          persisted: false,
          synchronized: false,
          executionMode: 'headless',
          validateOnly: false,
          compactedNoop: true,
          compactedIntoSingleUndo: false,
          results,
          draft: {
            draftId: entry.draftId,
            action: 'commit',
            status: 'committed_noop',
            baseRevision: entry.baseRevision,
            stagedBatchCount,
            stagedOperationCount,
            netDiff,
          },
        }
      }

      if (signal?.aborted) throw signal.reason
      if (hasLiveLease?.(projectId, sessionId)) {
        throw ClipDomainError.revisionConflict(
          envelope.revision,
          'A live Clip editor opened while the headless edit was in progress. Re-read with clip_get and retry.',
          0,
        )
      }
      const saved = store.save(envelope.projectId, finalProject, {
        expectedRevision: envelope.revision,
        binding: envelope.binding,
      })
      if (typeof onMediaImported === 'function') {
        for (const item of collectChangedMediaItems(entry.baseProject, finalProject)) {
          try {
            onMediaImported({ projectId: envelope.projectId, ...item, sessionId })
          } catch (error) {
            console.warn('[omnimux-clip] headless commit onMediaImported warning:', error?.message ?? String(error))
          }
        }
      }
      if (envelope.binding) {
        try {
          getWorkflowClip?.()?.saveDraft?.({ ...envelope.binding, revision: saved.revision })
        } catch (error) {
          console.warn('[omnimux-clip] headless saveDraft notification warning:', error?.message ?? String(error))
        }
      }
      shadowDrafts.discard(entry.draftId, { projectId: envelope.projectId, sessionKey })
      try {
        await deleteShadowDraftRecord(store.paths, envelope.projectId, entry.draftId)
      } catch (error) {
        console.warn('[omnimux-clip] headless commit draft cleanup warning:', error?.message ?? String(error))
      }
      return {
        requestId,
        projectId: envelope.projectId,
        mode: command.mode,
        description,
        durationSec,
        revision: saved.revision,
        revisionEpoch: 0,
        undoStep: false,
        persisted: true,
        synchronized: true,
        executionMode: 'headless',
        validateOnly: false,
        compactedNoop: false,
        compactedIntoSingleUndo: true,
        results,
        draft: {
          draftId: entry.draftId,
          action: 'commit',
          status: 'committed',
          baseRevision: entry.baseRevision,
          stagedBatchCount,
          stagedOperationCount,
          netDiff,
        },
      }
    })

    const reservation = { sessionKey, hash, pending, expiresAt: now() + LEDGER_TTL_MS }
    ledger.set(requestId, reservation)
    try {
      const outcome = await pending
      if (ledger.get(requestId) === reservation) {
        ledger.set(requestId, { sessionKey, hash, result: structuredClone(outcome), expiresAt: now() + LEDGER_TTL_MS })
      }
      return outcome
    } catch (error) {
      if (ledger.get(requestId) === reservation) {
        ledger.delete(requestId)
      }
      throw error
    }
  }

  async function getShadowDraft(projectId, draftId, { sessionId, expectedRevision, envelope: providedEnvelope } = {}) {
    const cleanId = assertProjectId(projectId)
    return withProjectQueue(cleanId, async () => {
      const envelope = providedEnvelope ?? store.load(cleanId)
      assertEnvelopeAccess(envelope, sessionId)
      const sessionKey = sessionId ?? 'anonymous'
      const { entry } = await getOrHydrateDraft(cleanId, draftId, {
        sessionKey,
        sessionId,
        expectedRevision: expectedRevision ?? envelope.revision,
        touch: false,
      })
      const effectiveExpectedRevision = expectedRevision ?? envelope.revision
      if (entry.baseRevision !== effectiveExpectedRevision) {
        throw ClipDomainError.revisionConflict(
          effectiveExpectedRevision,
          'The Clip version changed after this shadow draft was opened. Read the target project with clip_get and stage a new draft.',
          0,
        )
      }
      const netDiff = computeProjectNetDiff(entry.baseProject, entry.workingProject)
      return {
        project: structuredClone(entry.workingProject),
        draft: {
          draftId: entry.draftId,
          baseRevision: entry.baseRevision,
          stagedBatchCount: entry.stagedBatchCount,
          stagedOperationCount: entry.stagedOperationCount,
          isNoop: netDiff.isNoop,
          expiresAt: draftExpiresAt(entry.updatedAt),
        },
      }
    })
  }

  async function clearShadowDrafts(projectId) {
    if (projectId !== undefined) {
      const cleanId = assertProjectId(projectId)
      return withProjectQueue(cleanId, async () => {
        const removed = shadowDrafts.clearForProject(cleanId)
        await clearShadowDraftRecords(store.paths, cleanId)
        return removed
      })
    }
    const removed = shadowDrafts.clearAll()
    await clearShadowDraftRecords(store.paths, undefined)
    return removed
  }

  return { runHeadlessEdit, getShadowDraft, clearShadowDrafts }
}
