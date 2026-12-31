/**
 * plugins/omnimux-assets/src/protocol.js
 * Virtual Asset URI Protocol (`asset://<scope>/<logical-path>`)
 *
 * Provides cross-environment, portable virtual URIs for creative assets,
 * decoupling them from absolute disk paths on a specific machine.
 */

import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import { resolveAssetsPaths } from './paths.js'
import { AssetsError } from './mappings.js'

export const ASSET_PROTOCOL_PREFIX = 'asset://'

export const VALID_SCOPES = Object.freeze([
  'character',
  'scene',
  'prop',
  'material',
  'style',
  'audio',
  'costume',
  'pose',
  'accessory',
  'furniture',
  'animal',
  'lighting',
  'knowledge',
  'custom',
  'artifact',
  'workspace',
  'tmp',
])

const SCOPE_SET = new Set(VALID_SCOPES)
const CUSTOM_CATEGORY_SCOPE_RE = /^cat_[a-z0-9]{4,32}$/

/**
 * Check whether a string is a virtual asset URI.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isAssetUri(value) {
  if (typeof value !== 'string') return false
  return value.toLowerCase().startsWith(ASSET_PROTOCOL_PREFIX)
}

/**
 * Parse an asset URI into scope and logical subpath.
 * @param {string} uri
 * @returns {{ scope: string, path: string } | null}
 */
export function parseAssetUri(uri) {
  if (!isAssetUri(uri)) return null
  const body = uri.slice(ASSET_PROTOCOL_PREFIX.length)
  const slashIdx = body.indexOf('/')
  if (slashIdx === -1) {
    const scope = body.trim()
    if (!scope) return null
    return { scope, path: '' }
  }
  const scope = body.slice(0, slashIdx).trim()
  const path = body.slice(slashIdx + 1).replace(/^[\/\\]+/, '')
  if (!scope) return null
  return { scope, path }
}

/**
 * Build an asset URI from a scope and subpath.
 * @param {string} scope
 * @param {string} [subpath='']
 * @returns {string}
 */
export function formatAssetUri(scope, subpath = '') {
  const cleanScope = (scope || 'custom').trim().toLowerCase()
  const cleanPath = (subpath || '').replace(/^[\\\/]+/, '').replace(/\\/g, '/')
  return cleanPath ? `${ASSET_PROTOCOL_PREFIX}${cleanScope}/${cleanPath}` : `${ASSET_PROTOCOL_PREFIX}${cleanScope}`
}

/**
 * Convert an absolute or relative path into an asset URI if possible.
 * @param {string} diskPath
 * @param {{ scope?: string, homeDir?: string, env?: NodeJS.ProcessEnv, workspaceDir?: string }} [opts]
 * @returns {string}
 */
export function toAssetUri(diskPath, opts = {}) {
  if (isAssetUri(diskPath)) return diskPath
  const paths = resolveAssetsPaths({ homeDir: opts.homeDir, env: opts.env })
  const norm = normalize(diskPath)

  // 1. Artifact path
  if (norm.startsWith(paths.artifactsDir)) {
    const rel = relative(paths.artifactsDir, norm).replace(/\\/g, '/')
    return formatAssetUri('artifact', rel)
  }

  // 2. Assets base dir
  if (norm.startsWith(paths.dir)) {
    const rel = relative(paths.dir, norm).replace(/\\/g, '/')
    return formatAssetUri(opts.scope || 'custom', rel)
  }

  // 3. Workspace dir
  const ws = opts.workspaceDir ? normalize(opts.workspaceDir) : process.cwd()
  if (norm.startsWith(ws)) {
    const rel = relative(ws, norm).replace(/\\/g, '/')
    return formatAssetUri('workspace', rel)
  }

  // 4. Default fallback
  const base = norm.split(/[\/\\]/).pop() || ''
  return formatAssetUri(opts.scope || 'custom', base)
}

/**
 * Resolve an asset URI or direct path to a local absolute disk path.
 * @param {string} uriOrPath
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv, workspaceDir?: string }} [opts]
 * @returns {string}
 */
export function resolveAssetUri(uriOrPath, opts = {}) {
  if (typeof uriOrPath !== 'string' || !uriOrPath) return ''
  if (!isAssetUri(uriOrPath)) {
    return isAbsolute(uriOrPath) ? uriOrPath : resolve(opts.workspaceDir || process.cwd(), uriOrPath)
  }

  const body = uriOrPath.slice(ASSET_PROTOCOL_PREFIX.length)
  if (/[\x00-\x1f\x7f]/.test(body)) {
    throw new AssetsError('path-denied', 'asset URI contains control characters')
  }
  const slashIdx = body.indexOf('/')
  const rawScope = (slashIdx === -1 ? body : body.slice(0, slashIdx)).trim().toLowerCase()
  const rawSubpath = slashIdx === -1 ? '' : body.slice(slashIdx + 1)
  if (!rawScope || (!SCOPE_SET.has(rawScope) && !CUSTOM_CATEGORY_SCOPE_RE.test(rawScope))) {
    throw new AssetsError('path-denied', `unsupported asset URI scope: ${rawScope || '(empty)'}`)
  }
  if (rawSubpath) {
    let decodedSubpath = rawSubpath
    try {
      decodedSubpath = decodeURIComponent(rawSubpath)
    } catch {
      throw new AssetsError('path-denied', 'asset URI encoding is invalid')
    }
    for (const candidateSub of [rawSubpath, decodedSubpath]) {
      if (/[\x00-\x1f\x7f]/.test(candidateSub) || candidateSub.startsWith('/') || candidateSub.startsWith('\\') || /^[A-Za-z]:/.test(candidateSub)) {
        throw new AssetsError('path-denied', 'asset URI subpath must be relative')
      }
      const segs = candidateSub.replace(/\\/g, '/').split('/')
      if (segs.some((seg) => seg === '..')) {
        throw new AssetsError('path-denied', 'asset URI traversal is not allowed')
      }
    }
  }

  const paths = resolveAssetsPaths({ homeDir: opts.homeDir, env: opts.env })
  const baseDir = rawScope === 'artifact'
    ? resolve(paths.artifactsDir)
    : rawScope === 'workspace'
      ? resolve(opts.workspaceDir || process.cwd())
      : rawScope === 'tmp'
        ? resolve(paths.dir, 'tmp')
        : resolve(paths.dir, rawScope)

  const target = resolve(baseDir, rawSubpath)
  if (target !== baseDir && !target.startsWith(baseDir + sep)) {
    throw new AssetsError('path-denied', 'asset URI escapes allowed root')
  }
  return target
}
