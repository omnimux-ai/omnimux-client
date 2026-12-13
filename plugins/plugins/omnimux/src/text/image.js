import { OmnimuxError } from '../errors/omnimux-error.js'
import {
  decodeMediaDataUri,
  detectImageMagic,
  fetchPublicRemoteMedia,
  readLocalMediaFile,
  unwrapLocalAssetUrl,
} from '../media/source-loader.js'

const MIME_MEDIA = Object.freeze({
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/webp': 'image/webp',
  'image/gif': 'image/gif',
  'image/bmp': 'image/bmp',
  'image/tiff': 'image/tiff',
  'image/heic': 'image/heic',
  'image/heif': 'image/heif',
})

const DEFAULT_BYTE_CAP = 10 * 1024 * 1024

export { detectImageMagic as mediaFromMagic }

/**
 * Probe one image from an absolute path, http(s) URL, or data URI. The
 * returned MIME and byte count come from the loaded bytes and are safe for
 * SubmitGuard admission; this function has no durable-store side effect.
 * @param {string} source
 * @param {{
 *   attachments: { imageLimits?: { maxImageBytes?: number, mediaTypes?: string[] } },
 *   fetcher?: typeof fetch,
 *   lookup?: Function,
 *   requestImpl?: Function,
 *   signal?: AbortSignal,
 * }} deps
 */
export async function probeTextImage(source, deps) {
  const raw = String(source || '').trim()
  if (!raw) {
    throw new OmnimuxError('omnimux-invalid-request', 'image is empty')
  }
  const resolvedSource = unwrapLocalAssetUrl(raw)
  const cap = deps.attachments.imageLimits?.maxImageBytes ?? DEFAULT_BYTE_CAP

  let loaded
  if (resolvedSource.startsWith('data:')) {
    loaded = decodeDataUri(resolvedSource)
  } else if (/^https?:\/\//i.test(resolvedSource)) {
    const fetched = await fetchPublicRemoteMedia(resolvedSource, {
      label: 'image',
      maxBytes: cap,
      asBuffer: false,
      fetcher: deps.fetcher,
      lookup: deps.lookup,
      requestImpl: deps.requestImpl,
      signal: deps.signal,
      formatNetworkError: (error) => `failed to fetch image: ${error instanceof Error ? error.message : String(error)}`,
      formatHttpError: (status) => `image URL returned HTTP ${status}`,
    })
    loaded = {
      data: fetched.data,
      mediaType: fetched.contentType ? MIME_MEDIA[fetched.contentType] : undefined,
      name: fetched.name,
    }
  } else {
    loaded = await readLocalMediaFile(resolvedSource, {
      label: 'image',
      maxBytes: cap,
      asBuffer: false,
      signal: deps.signal,
    })
  }

  const probedMediaType = detectImageMagic(loaded.data)
  if (!probedMediaType) {
    throw new OmnimuxError('omnimux-invalid-request', 'image format is not recognized')
  }
  if (loaded.mediaType && loaded.mediaType !== probedMediaType) {
    throw new OmnimuxError('omnimux-invalid-request', `image MIME ${loaded.mediaType} does not match its bytes`)
  }
  const mediaType = probedMediaType
  const allowed = deps.attachments.imageLimits?.mediaTypes
  if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(mediaType)) {
    throw new OmnimuxError('omnimux-invalid-request', `image type ${mediaType} is not accepted`)
  }
  if (loaded.data.byteLength > cap) {
    throw new OmnimuxError('omnimux-invalid-request', `image exceeds ${cap} bytes`)
  }
  return {
    data: loaded.data,
    mediaType,
    name: loaded.name,
    sizeBytes: loaded.data.byteLength,
  }
}

/**
 * Commit a previously probed image through the durable attachment store.
 * @param {{ data: Uint8Array, mediaType: string, name: string }} image
 * @param {{ saveImage: Function }} attachments
 */
export function saveProbedTextImage(image, attachments) {
  return attachments.saveImage({
    data: image.data,
    mediaType: image.mediaType,
    name: image.name,
  })
}

/**
 * Pack a previously probed image as a chat-completions `image_url` part. Mirrors
 * `toVideoImageUrlPart` so a routed text request can carry its images through
 * the direct path instead of falling back to `llm.stream`.
 * @param {{ data: Uint8Array, mediaType: string }} image
 * @returns {{ type: 'image_url', image_url: { url: string } }}
 */
export function toImageUrlPart(image) {
  const bytes = image?.data
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new OmnimuxError('omnimux-invalid-request', 'image pack requires probed bytes')
  }
  const mediaType = typeof image.mediaType === 'string' ? image.mediaType : ''
  if (!mediaType.startsWith('image/')) {
    throw new OmnimuxError('omnimux-invalid-request', 'image pack requires an image media type')
  }
  return {
    type: 'image_url',
    image_url: { url: `data:${mediaType};base64,${Buffer.from(bytes).toString('base64')}` },
  }
}

/**
 * @param {string} uri
 */
export function decodeDataUri(uri) {
  const decoded = decodeMediaDataUri(uri, {
    label: 'image',
    asBuffer: false,
    rejectEmpty: false,
    stripBase64Whitespace: false,
  })
  const declared = decoded.mediaType ? MIME_MEDIA[decoded.mediaType] : undefined
  return { data: decoded.data, mediaType: declared ?? detectImageMagic(decoded.data), name: 'image' }
}
