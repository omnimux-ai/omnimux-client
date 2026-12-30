import { OmnimuxError } from '../errors/omnimux-error.js'
import {
  decodeMediaDataUri,
  fetchPublicRemoteMedia,
  readLocalMediaFile,
  unwrapLocalAssetUrl,
} from '../media/source-loader.js'

const MIME_MEDIA = Object.freeze({
  'audio/mp3': 'audio/mp3',
  'audio/mpeg': 'audio/mpeg',
  'audio/wav': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/m4a': 'audio/m4a',
  'audio/x-m4a': 'audio/m4a',
  'audio/webm': 'audio/webm',
})

const DEFAULT_BYTE_CAP = 25 * 1024 * 1024

/**
 * Load one short audio from an absolute path or data URI and return a
 * `data:audio/…;base64,…` URI for the chat-completions transport.
 * @param {string} source
 * @param {{
 *   maxAudioBytes?: number,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 * }} [opts]
 */
export async function loadTextAudio(source, opts = {}) {
  const probed = await probeTextAudio(source, opts)
  return {
    dataUri: `data:${probed.mediaType};base64,${Buffer.from(probed.data).toString('base64')}`,
    mediaType: probed.mediaType,
    bytes: probed.sizeBytes,
    name: probed.name,
  }
}

/**
 * Read and identify an audio without repacking it for chat transport.
 * @param {string} source
 * @param {{ maxAudioBytes?: number, fetcher?: typeof fetch, signal?: AbortSignal }} [opts]
 */
export async function probeTextAudio(source, opts = {}) {
  const raw = String(source || '').trim()
  if (!raw) {
    throw new OmnimuxError('omnimux-invalid-request', 'audio is empty')
  }
  const resolvedSource = unwrapLocalAssetUrl(raw)
  const cap = typeof opts.maxAudioBytes === 'number' && opts.maxAudioBytes > 0
    ? opts.maxAudioBytes
    : DEFAULT_BYTE_CAP

  let loaded
  if (resolvedSource.startsWith('data:')) {
    const decoded = decodeMediaDataUri(resolvedSource, {
      label: 'audio',
      requireBase64: true,
      rejectEmpty: true,
      emptyMessage: 'audio data URI has no content',
      nonBase64Message: 'audio data URI must be base64',
    })
    loaded = {
      data: decoded.data,
      mediaType: decoded.mediaType && MIME_MEDIA[decoded.mediaType] ? MIME_MEDIA[decoded.mediaType] : undefined,
      name: 'data-audio',
    }
  } else if (/^https?:\/\//i.test(resolvedSource)) {
    const fetched = await fetchPublicRemoteMedia(resolvedSource, {
      label: 'audio',
      maxBytes: cap,
      asBuffer: true,
      fetcher: opts.fetcher,
      lookup: opts.lookup,
      requestImpl: opts.requestImpl,
      signal: opts.signal,
      formatNetworkError: (error) => `failed to fetch audio: ${error instanceof Error ? error.message : String(error)}`,
      formatHttpError: (status) => `audio URL returned HTTP ${status}`,
    })
    loaded = {
      data: fetched.data,
      mediaType: fetched.contentType && MIME_MEDIA[fetched.contentType] ? MIME_MEDIA[fetched.contentType] : undefined,
      name: fetched.name,
    }
  } else {
    loaded = await readLocalMediaFile(resolvedSource, {
      label: 'audio',
      maxBytes: cap,
      asBuffer: true,
      signal: opts.signal,
      includePathInAbsoluteError: true,
    })
  }

  const probedMediaType = mediaFromAudioMagic(loaded.data, loaded.mediaType)
  if (!probedMediaType) {
    throw new OmnimuxError('omnimux-invalid-request', 'audio must be MP3, WAV, M4A, WebM, or MPEG')
  }
  const mediaType = probedMediaType
  if (loaded.data.byteLength > cap) {
    throw new OmnimuxError('omnimux-invalid-request', `audio exceeds ${cap} bytes`)
  }
  return {
    data: loaded.data,
    mediaType,
    sizeBytes: loaded.data.byteLength,
    name: loaded.name,
  }
}

export function toAudioImageUrlPart(media) {
  if (!media || typeof media !== 'object') {
    throw new OmnimuxError('omnimux-invalid-request', 'media object is required')
  }
  const url = typeof media.dataUri === 'string' && media.dataUri.trim()
  if (!url || !url.startsWith('data:audio/')) {
    throw new OmnimuxError('omnimux-invalid-request', 'audio must have a data:audio URI')
  }
  return {
    type: 'image_url',
    image_url: { url },
  }
}

export function mediaFromAudioMagic(bytes, declaredMime) {
  if (declaredMime && MIME_MEDIA[declaredMime]) return MIME_MEDIA[declaredMime]
  // RIFF .... WAVE
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) {
    return 'audio/wav'
  }
  // ID3v2
  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return 'audio/mp3'
  }
  // MP3 frame sync: 0xFF followed by 0xFB, 0xF3, 0xF2
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    return 'audio/mp3'
  }
  // WebM (EBML header)
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'audio/webm'
  }
  // ISO BMFF ftyp box: accept only explicit M4A / M4B audio brands (not generic video-only isom/mp42)
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const declaredBoxSize = view.getUint32(0, false)
    if (declaredBoxSize < 12) return undefined
    const brandEnd = Math.min(declaredBoxSize, bytes.length, 64)
    const isM4aBrand = (offset) => (
      offset + 4 <= bytes.length
      && bytes[offset] === 0x4d
      && bytes[offset + 1] === 0x34
      && (bytes[offset + 2] === 0x41 || bytes[offset + 2] === 0x42)
      && bytes[offset + 3] === 0x20
    )
    if (isM4aBrand(8)) return 'audio/m4a'
    for (let offset = 16; offset + 4 <= brandEnd; offset += 4) {
      if (isM4aBrand(offset)) return 'audio/m4a'
    }
  }
  return undefined
}
