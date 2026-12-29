/**
 * Pure input and static HTML safety validator for sandboxed L2 code-motion clips.
 * Zero host I/O: all filesystem, browser, and FFmpeg work happens downstream.
 */
import { ClipDomainError } from '../errors.js'

export const MOTION_MAX_HTML_BYTES = 256 * 1024
export const MOTION_MAX_PARAMS_BYTES = 32 * 1024
export const MOTION_MIN_DIM = 240
export const MOTION_MAX_DIM = 1920
export const MOTION_MIN_DURATION_SEC = 0.5
export const MOTION_MAX_DURATION_SEC = 15
export const MOTION_MAX_FRAMES = 600
export const MOTION_ALLOWED_FPS = Object.freeze([24, 25, 30, 60])
export const MOTION_MAX_ASSETS = 8

const ALIAS_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/
const REF_ID_RE = /^[\p{L}\p{N}_.:-]{1,256}$/u
const WORKSPACE_ID_RE = /^ws_[A-Za-z0-9_-]{1,128}$/u
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const SAFE_XMLNS_RES = [
  /xmlns(?::[a-z0-9_-]+)?\s*=\s*(['"])http:\/\/www\.w3\.org\/2000\/svg\1/gi,
  /xmlns(?::[a-z0-9_-]+)?\s*=\s*(['"])http:\/\/www\.w3\.org\/1999\/xlink\1/gi,
  /xmlns(?::[a-z0-9_-]+)?\s*=\s*(['"])http:\/\/www\.w3\.org\/XML\/1998\/namespace\1/gi,
]

const SAFE_RASTER_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]{1,200000}$/i

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function findPrototypePollutionKey(value, path = 'params', depth = 0) {
  if (depth > 16) return `${path} exceeds maximum nesting depth (16)`
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const err = findPrototypePollutionKey(value[i], `${path}[${i}]`, depth + 1)
      if (err) return err
    }
    return null
  }
  if (!value || typeof value !== 'object') return null
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return `${path}.${key} uses a reserved property name`
    const err = findPrototypePollutionKey(value[key], `${path}.${key}`, depth + 1)
    if (err) return err
  }
  return null
}

function decodeHtmlNumericRefs(input) {
  return String(input)
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const cp = Number.parseInt(hex, 16)
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const cp = Number.parseInt(dec, 10)
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
}

function scrubSafeXmlns(text) {
  let out = String(text)
  for (const re of SAFE_XMLNS_RES) {
    out = out.replace(re, '')
  }
  return out
}

/**
 * Scan scene HTML statically for external URLs, base-tag hijack, dangerous schemes,
 * and raw networking APIs.
 * @param {string} html
 * @returns {string[]}
 */
export function scanSceneHtml(html) {
  const errors = []
  const scrubbed = scrubSafeXmlns(html)
  // De-obfuscate numeric character entities and control chars inserted inside scheme names (WHATWG URL stripping).
  const normalized = scrubSafeXmlns(decodeHtmlNumericRefs(scrubbed).replace(/[\u0000-\u001f\u007f]+/g, ''))
  const haystack = `${scrubbed}\n${normalized}`

  if (/<base\b/i.test(haystack)) {
    errors.push('html must not contain <base> elements')
  }
  if (/\b(?:https?|wss?|ftp|file):\/\//i.test(haystack)) {
    errors.push('html must not contain external or file URLs (use local /libs/ or /assets/<alias>)')
  }
  if (/\b(?:javascript|vbscript):/i.test(haystack)) {
    errors.push('html must not contain javascript: or vbscript: URLs')
  }
  if (/(?:src|srcset|href|action|formaction|poster|data)\s*=\s*(['"`]?)\s*\/\//i.test(haystack)
    || /url\s*\(\s*(['"`]?)\s*\/\//i.test(haystack)
    || /@import\s+(?:url\s*\(\s*)?(['"`]?)\s*\/\//i.test(haystack)) {
    errors.push('html must not contain protocol-relative // URLs')
  }
  if (/\b(?:WebSocket|EventSource|sendBeacon)\b/.test(haystack)) {
    errors.push('html must not use WebSocket, EventSource, or sendBeacon')
  }

  const dataUriRe = /(?:^|[\s"'`(=,;])(data:(?:[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+|[,;])[^\s"'`)`<>]*)/gi
  const dataMatches = [...scrubbed.matchAll(dataUriRe), ...normalized.matchAll(dataUriRe)]
  for (const match of dataMatches) {
    const uri = match[1].replace(/\s+/g, '')
    if (!SAFE_RASTER_DATA_RE.test(uri)) {
      if (/^data:image\//i.test(uri)) {
        errors.push('data:image URIs in html are restricted to png/jpeg/webp base64 up to 200 KB')
      } else {
        errors.push(`unsupported data: URI in html (${uri.slice(0, 48)})`)
      }
      break
    }
  }
  return errors
}

function validateAssets(rawAssets, errors) {
  if (rawAssets === undefined) return []
  if (!Array.isArray(rawAssets)) {
    errors.push('assets must be an array')
    return []
  }
  if (rawAssets.length > MOTION_MAX_ASSETS) {
    errors.push(`assets may contain at most ${MOTION_MAX_ASSETS} entries`)
    return []
  }
  const seenAliases = new Set()
  const normalized = []
  rawAssets.forEach((entry, index) => {
    const label = `assets[${index}]`
    if (!isPlainObject(entry)) {
      errors.push(`${label} must be an object`)
      return
    }
    const alias = typeof entry.alias === 'string' ? entry.alias.trim() : ''
    if (!ALIAS_RE.test(alias)) {
      errors.push(`${label}.alias must be 1-48 ASCII identifier characters`)
      return
    }
    if (seenAliases.has(alias)) {
      errors.push(`${label}.alias duplicates "${alias}"`)
      return
    }
    seenAliases.add(alias)

    const hasLibrary = entry.libraryAssetId !== undefined
    const hasProject = entry.projectAssetId !== undefined
    const hasProduct = entry.productId !== undefined
    const hasInspiration = entry.inspirationId !== undefined
    const hasCanvas = entry.canvasNodeId !== undefined
    const hasRef = entry.ref !== undefined
    if (Number(hasLibrary) + Number(hasProject) + Number(hasProduct) + Number(hasInspiration) + Number(hasCanvas) + Number(hasRef) !== 1) {
      errors.push(`${label} must specify exactly one of libraryAssetId, projectAssetId, productId, inspirationId, canvasNodeId, or ref`)
      return
    }
    if (entry.path !== undefined || entry.sourceUrl !== undefined || entry.url !== undefined) {
      errors.push(`${label} must not pass raw filesystem paths or URLs`)
      return
    }
    if (hasRef) {
      const trimmedRef = typeof entry.ref === 'string' ? entry.ref.trim() : ''
      const isLocalAtRef = trimmedRef.startsWith('@/')
        || trimmedRef.startsWith('@~/')
        || (trimmedRef.length >= 3 && trimmedRef[0] === '@' && trimmedRef[1] === '~' && trimmedRef.charCodeAt(2) === 92)
        || /^@"(?:[\\/~]|[A-Za-z]:[\\/])|^@[A-Za-z]:[\\/]/.test(trimmedRef)
      if (!trimmedRef || isLocalAtRef || (!trimmedRef.startsWith('@') && !trimmedRef.startsWith('asset:') && !trimmedRef.startsWith('rival:'))) {
        errors.push(`${label}.ref must be a valid virtual media reference`)
        return
      }
      normalized.push({ alias, kind: 'ref', ref: trimmedRef })
      return
    }
    if (hasProduct) {
      if (typeof entry.productId !== 'string' || !REF_ID_RE.test(entry.productId)) {
        errors.push(`${label}.productId is invalid`)
        return
      }
      if (entry.productMediaId !== undefined && (typeof entry.productMediaId !== 'string' || !REF_ID_RE.test(entry.productMediaId))) {
        errors.push(`${label}.productMediaId is invalid`)
        return
      }
      normalized.push({
        alias,
        kind: 'product-media',
        productId: entry.productId,
        ...(entry.productMediaId !== undefined ? { productMediaId: entry.productMediaId } : {}),
      })
      return
    }
    if (hasInspiration) {
      if (typeof entry.inspirationId !== 'string' || !REF_ID_RE.test(entry.inspirationId)) {
        errors.push(`${label}.inspirationId is invalid`)
        return
      }
      if (entry.mediaKey !== undefined && (typeof entry.mediaKey !== 'string' || !REF_ID_RE.test(entry.mediaKey))) {
        errors.push(`${label}.mediaKey is invalid`)
        return
      }
      normalized.push({
        alias,
        kind: 'inspiration-media',
        inspirationId: entry.inspirationId,
        ...(entry.mediaKey !== undefined ? { mediaKey: entry.mediaKey } : {}),
      })
      return
    }
    if (hasCanvas) {
      if (typeof entry.canvasNodeId !== 'string' || !REF_ID_RE.test(entry.canvasNodeId)) {
        errors.push(`${label}.canvasNodeId is invalid`)
        return
      }
      if (typeof entry.workspaceId !== 'string' || !WORKSPACE_ID_RE.test(entry.workspaceId)) {
        errors.push(`${label}.workspaceId is required and must be valid for canvasNodeId`)
        return
      }
      const outputIndex = entry.outputIndex === undefined ? 0 : entry.outputIndex
      if (!Number.isSafeInteger(outputIndex) || outputIndex < 0 || outputIndex > 256) {
        errors.push(`${label}.outputIndex must be an integer between 0 and 256`)
        return
      }
      normalized.push({
        alias,
        kind: 'canvas-node',
        workspaceId: entry.workspaceId,
        nodeId: entry.canvasNodeId,
        outputIndex,
      })
      return
    }
    if (hasLibrary) {
      if (typeof entry.libraryAssetId !== 'string' || !REF_ID_RE.test(entry.libraryAssetId)) {
        errors.push(`${label}.libraryAssetId is invalid`)
        return
      }
      if (entry.fileId !== undefined && (typeof entry.fileId !== 'string' || !REF_ID_RE.test(entry.fileId))) {
        errors.push(`${label}.fileId is invalid`)
        return
      }
      normalized.push({
        alias,
        kind: 'library-file',
        libraryAssetId: entry.libraryAssetId,
        ...(entry.fileId !== undefined ? { fileId: entry.fileId } : {}),
      })
      return
    }
    if (typeof entry.projectAssetId !== 'string' || !REF_ID_RE.test(entry.projectAssetId)) {
      errors.push(`${label}.projectAssetId is invalid`)
      return
    }
    if (entry.workspaceId !== undefined && (typeof entry.workspaceId !== 'string' || !WORKSPACE_ID_RE.test(entry.workspaceId))) {
      errors.push(`${label}.workspaceId is invalid`)
      return
    }
    normalized.push({
      alias,
      kind: 'project-asset',
      projectAssetId: entry.projectAssetId,
      ...(entry.workspaceId !== undefined ? { workspaceId: entry.workspaceId } : {}),
    })
  })
  return normalized
}

/**
 * Validate and normalize render parameters for create or versioned re-render.
 * Throws `ClipDomainError('motion-invalid-scene', ...)` when invalid.
 */
export function validateMotionRenderInput(raw, { isUpdate = false, fallback = {} } = {}) {
  if (!isPlainObject(raw)) {
    throw new ClipDomainError('motion-invalid-scene', 'Motion scene input must be a JSON object.')
  }
  const errors = []

  const rawName = raw.name !== undefined ? raw.name : fallback.name
  let name = 'Code motion clip'
  if (rawName !== undefined) {
    if (typeof rawName !== 'string' || !rawName.trim() || rawName.trim().length > 120) {
      errors.push('name must be a non-empty string up to 120 characters')
    } else {
      name = rawName.trim()
    }
  }

  const width = raw.width !== undefined ? raw.width : (fallback.width ?? 1080)
  const height = raw.height !== undefined ? raw.height : (fallback.height ?? 1920)
  for (const [key, val] of [['width', width], ['height', height]]) {
    if (!Number.isInteger(val) || val < MOTION_MIN_DIM || val > MOTION_MAX_DIM || val % 2 !== 0) {
      errors.push(`${key} must be an even integer between ${MOTION_MIN_DIM} and ${MOTION_MAX_DIM}`)
    }
  }

  const fps = raw.fps !== undefined ? raw.fps : (fallback.fps ?? 30)
  if (!MOTION_ALLOWED_FPS.includes(fps)) {
    errors.push(`fps must be one of ${MOTION_ALLOWED_FPS.join(', ')}`)
  }

  const durationSec = raw.durationSec !== undefined ? raw.durationSec : (fallback.durationSec ?? 4)
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec)
    || durationSec < MOTION_MIN_DURATION_SEC || durationSec > MOTION_MAX_DURATION_SEC) {
    errors.push(`durationSec must be between ${MOTION_MIN_DURATION_SEC} and ${MOTION_MAX_DURATION_SEC} seconds`)
  }

  const totalFrames = (MOTION_ALLOWED_FPS.includes(fps) && typeof durationSec === 'number' && Number.isFinite(durationSec))
    ? Math.max(1, Math.round(durationSec * fps))
    : 0
  if (totalFrames > MOTION_MAX_FRAMES) {
    errors.push(`totalFrames (${totalFrames}) exceeds limit (${MOTION_MAX_FRAMES})`)
  }

  const webgl = raw.webgl !== undefined ? raw.webgl : (fallback.webgl ?? false)
  if (typeof webgl !== 'boolean') {
    errors.push('webgl must be a boolean')
  }

  const rawParams = raw.params !== undefined ? raw.params : (fallback.params ?? {})
  let params = {}
  if (!isPlainObject(rawParams)) {
    errors.push('params must be a plain JSON object')
  } else {
    const pollutionErr = findPrototypePollutionKey(rawParams)
    if (pollutionErr) {
      errors.push(pollutionErr)
    } else {
      let json = ''
      const failParam = (msg) => errors.push(msg)
      try {
        json = JSON.stringify(rawParams)
      } catch (err) {
        failParam(`params must be serializable JSON: ${err?.message ?? 'invalid'}`)
      }
      if (json && Buffer.byteLength(json, 'utf8') > MOTION_MAX_PARAMS_BYTES) {
        failParam(`params exceeds ${MOTION_MAX_PARAMS_BYTES} bytes`)
      } else if (json) {
        params = JSON.parse(json)
      }
    }
  }

  const htmlSource = raw.html !== undefined ? raw.html : (isUpdate ? fallback.html : undefined)
  let html = ''
  if (typeof htmlSource !== 'string' || !htmlSource.trim()) {
    errors.push('html must be a non-empty HTML document string')
  } else {
    const htmlBytes = Buffer.byteLength(htmlSource, 'utf8')
    if (htmlBytes > MOTION_MAX_HTML_BYTES) {
      errors.push(`html (${htmlBytes} bytes) exceeds limit (${MOTION_MAX_HTML_BYTES} bytes)`)
    } else {
      html = htmlSource
      errors.push(...scanSceneHtml(html))
    }
  }

  const assets = validateAssets(raw.assets !== undefined ? raw.assets : fallback.assets, errors)

  if (errors.length > 0) {
    throw new ClipDomainError('motion-invalid-scene', `Invalid motion scene: ${errors[0]}`, { errors })
  }

  return {
    name,
    width,
    height,
    fps,
    durationSec: Number((totalFrames / fps).toFixed(4)),
    totalFrames,
    webgl,
    params,
    html,
    assets,
  }
}
