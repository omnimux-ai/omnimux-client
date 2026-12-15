import { extname } from 'node:path'
import { OmnimuxError } from '../errors/omnimux-error.js'
import {
  decodeMediaDataUri,
  fetchPublicRemoteMedia,
  fetchPublicRemoteResponse,
  isPublicMediaUrl,
  readLocalMediaFile,
  unwrapLocalAssetUrl,
} from '../media/source-loader.js'

const DOCUMENT_MIME_BY_EXTENSION = Object.freeze({
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.key': 'application/vnd.apple.keynote',
  '.pages': 'application/vnd.apple.pages',
  '.numbers': 'application/vnd.apple.numbers',
  '.md': 'text/markdown',
})

/**
 * Probe a public document URL without downloading the document body. APIMart
 * defines document formats by file kind, so a recognized URL extension is the
 * stable MIME source; Content-Length supplies the size gate.
 * @param {string} source
 * @param {{ fetcher?: typeof fetch, signal?: AbortSignal, maxDocumentBytes?: number }} [opts]
 */
export async function probeRemoteDocument(source, opts = {}) {
  const value = String(source || '').trim()
  let parsed
  try {
    parsed = new URL(value)
  } catch {
    throw new OmnimuxError('omnimux-invalid-request', 'document must be a public HTTP(S) URL')
  }
  if (!isPublicMediaUrl(value)) {
    throw new OmnimuxError('omnimux-invalid-request', 'document must be a public HTTP(S) URL')
  }
  const mime = DOCUMENT_MIME_BY_EXTENSION[extname(parsed.pathname).toLowerCase()]
  if (!mime) {
    throw new OmnimuxError('omnimux-invalid-request', 'document URL extension is not supported by APIMart')
  }
  const { response } = await fetchPublicRemoteResponse(value, {
    method: 'HEAD',
    label: 'document',
    fetcher: opts.fetcher,
    lookup: opts.lookup,
    requestImpl: opts.requestImpl,
    signal: opts.signal,
    errorCode: 'omnimux-invalid-request',
    formatNetworkError: (error) => `failed to probe document: ${error instanceof Error ? error.message : String(error)}`,
  })
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {})
    throw new OmnimuxError('omnimux-invalid-request', `document URL returned HTTP ${response.status}`)
  }
  const declaredHeader = response.headers?.get?.('content-length')
  const declared = typeof declaredHeader === 'string' && declaredHeader.trim() !== ''
    ? Number(declaredHeader)
    : Number.NaN
  if (!Number.isFinite(declared) || declared < 0) {
    throw new OmnimuxError('omnimux-invalid-request', 'document URL did not provide Content-Length')
  }
  const cap = opts.maxDocumentBytes
  if (typeof cap === 'number' && Number.isFinite(cap) && cap >= 0 && declared > cap) {
    throw new OmnimuxError('omnimux-invalid-request', `document exceeds ${cap} bytes`)
  }
  return { mime, sizeBytes: declared }
}

export const APIMART_DOCUMENT_MIMES = Object.freeze([...new Set(Object.values(DOCUMENT_MIME_BY_EXTENSION))])

const DEFAULT_BYTE_CAP = 50 * 1024 * 1024

/**
 * Load one document from an absolute path or data URI and return a
 * `data:application/pdf;base64,…` URI for chat-completions transport.
 * @param {string} source
 * @param {{
 *   maxDocumentBytes?: number,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 * }} [opts]
 */
export async function loadTextDocument(source, opts = {}) {
  const probed = await probeTextDocument(source, opts)
  return {
    dataUri: `data:${probed.mediaType};base64,${Buffer.from(probed.data).toString('base64')}`,
    mediaType: probed.mediaType,
    bytes: probed.sizeBytes,
    name: probed.name,
  }
}

/**
 * Read and identify a document without repacking it for chat transport.
 * @param {string} source
 * @param {{ maxDocumentBytes?: number, fetcher?: typeof fetch, signal?: AbortSignal }} [opts]
 */
export async function probeTextDocument(source, opts = {}) {
  const raw = String(source || '').trim()
  if (!raw) {
    throw new OmnimuxError('omnimux-invalid-request', 'document is empty')
  }
  const resolvedSource = unwrapLocalAssetUrl(raw)
  const cap = typeof opts.maxDocumentBytes === 'number' && opts.maxDocumentBytes > 0
    ? opts.maxDocumentBytes
    : DEFAULT_BYTE_CAP

  let loaded
  if (resolvedSource.startsWith('data:')) {
    const decoded = decodeMediaDataUri(resolvedSource, {
      label: 'document',
      requireBase64: true,
      rejectEmpty: true,
      emptyMessage: 'document data URI has no content',
      nonBase64Message: 'document data URI must be base64',
    })
    loaded = {
      data: decoded.data,
      mediaType: decoded.mediaType === 'application/pdf' ? 'application/pdf' : undefined,
      name: 'data-document',
    }
  } else if (/^https?:\/\//i.test(resolvedSource)) {
    const fetched = await fetchPublicRemoteMedia(resolvedSource, {
      label: 'document',
      maxBytes: cap,
      asBuffer: true,
      fetcher: opts.fetcher,
      lookup: opts.lookup,
      requestImpl: opts.requestImpl,
      signal: opts.signal,
      formatNetworkError: (error) => `failed to fetch document: ${error instanceof Error ? error.message : String(error)}`,
      formatHttpError: (status) => `document URL returned HTTP ${status}`,
    })
    loaded = {
      data: fetched.data,
      mediaType: fetched.contentType === 'application/pdf' ? 'application/pdf' : undefined,
      name: fetched.name === 'document' ? 'document.pdf' : fetched.name,
    }
  } else {
    loaded = await readLocalMediaFile(resolvedSource, {
      label: 'document',
      maxBytes: cap,
      asBuffer: true,
      signal: opts.signal,
      includePathInAbsoluteError: true,
    })
  }

  const probedMediaType = mediaFromDocumentMagic(loaded.data)
  if (!probedMediaType) {
    throw new OmnimuxError('omnimux-invalid-request', 'document must be a valid PDF file')
  }
  if (loaded.mediaType && loaded.mediaType !== probedMediaType) {
    throw new OmnimuxError('omnimux-invalid-request', `document MIME ${loaded.mediaType} does not match its bytes`)
  }
  const mediaType = probedMediaType
  if (loaded.data.byteLength > cap) {
    throw new OmnimuxError('omnimux-invalid-request', `document exceeds ${cap} bytes`)
  }
  return {
    data: loaded.data,
    mediaType,
    sizeBytes: loaded.data.byteLength,
    name: loaded.name,
  }
}

export function toDocumentImageUrlPart(media) {
  if (!media || typeof media !== 'object') {
    throw new OmnimuxError('omnimux-invalid-request', 'media object is required')
  }
  const url = typeof media.dataUri === 'string' && media.dataUri.trim()
  if (!url || !url.startsWith('data:application/pdf')) {
    throw new OmnimuxError('omnimux-invalid-request', 'document must have a data:application/pdf URI')
  }
  return {
    type: 'image_url',
    image_url: { url },
  }
}

export function mediaFromDocumentMagic(bytes) {
  // %PDF-
  if (bytes && bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return 'application/pdf'
  }
  return undefined
}

