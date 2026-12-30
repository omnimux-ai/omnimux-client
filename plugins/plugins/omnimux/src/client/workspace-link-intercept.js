/**
 * Lightweight workspace-relative link interception for DSH native ui-sidebar-right.
 *
 * Ports the heuristic candidate-path recognizer previously carried by
 * `dsh-better-sidebar` into OmniMux Hub with strict workspace-root containment,
 * routing resolved relative file links to `ctx.sidebarRight.openResource(...)`
 * using DSH's canonical `dsh-resource://file/session/<sessionId>/<path>` URI.
 */

import { currentSessionId, getWorkbenchSidebarRight, hostDocument, hostWindow } from './workbench/host-adapter.js'
import { getReplaceablePreviewTabId as defaultGetReplaceablePreviewTabId } from './workbench/preview-slot.js'

const KNOWN_EXACT_FILES = new Set([
  'makefile',
  'dockerfile',
  'license',
  'agents.md',
  'claude.md',
  'gemini.md',
  'readme.md',
  '.gitignore',
  '.editorconfig',
  '.npmrc',
  '.prettierrc',
  '.eslintrc',
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'gemfile',
  'procfile',
])

const KNOWN_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif', 'apng',
  'mp4', 'webm', 'mov', 'm4v', 'ogv', 'mp3', 'wav', 'flac', 'ogg', 'm4a', 'opus', 'aac',
  'md', 'markdown', 'pdf', 'txt', 'csv', 'tsv', 'json', 'jsonc', 'json5',
  'yaml', 'yml', 'toml', 'xml', 'html', 'htm',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts',
  'py', 'sh', 'bash', 'zsh', 'css', 'scss', 'less', 'sql',
  'go', 'rs', 'java', 'c', 'cpp', 'h', 'hpp', 'vue', 'svelte',
  'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt',
])

const INVALID_CHARS_REGEX = /[<>:"|?*`\n\r\t\0]/
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/
const CODE_EXPRESSION_REGEX = /(?:=>|==|!=|&&|\|\||;|\{|\}|\(|\))/
const URI_SCHEME_REGEX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const WINDOWS_DRIVE_REGEX = /^[A-Za-z]:/
const FILE_ADDRESS_PREFIX = 'dsh-resource://file/'

/**
 * Determine whether a string token looks like a workspace file path.
 * @param {string} value
 * @returns {boolean}
 */
export function isCandidateFilePath(value) {
  if (!value || typeof value !== 'string') return false
  const trimmed = value.trim()
  const len = trimmed.length
  if (len < 2 || len > 300) return false
  if (INVALID_CHARS_REGEX.test(trimmed) || CONTROL_CHARS_REGEX.test(trimmed)) return false
  if (CODE_EXPRESSION_REGEX.test(trimmed)) return false

  const lower = trimmed.toLowerCase()
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('data:')) {
    return false
  }
  if (trimmed.startsWith('-')) return false

  const baseName = lower.split(/[\\/]/).pop() ?? ''
  if (KNOWN_EXACT_FILES.has(baseName)) return true

  const hasSlash = trimmed.includes('/') || trimmed.includes('\\')
  if (hasSlash) {
    if (trimmed.includes(' / ') || trimmed.includes(' \\ ')) return false
    if (trimmed === 'a/' || trimmed === 'b/') return false

    const dotIndex = trimmed.lastIndexOf('.')
    if (dotIndex > 0 && dotIndex < trimmed.length - 1) {
      const ext = trimmed.slice(dotIndex + 1).toLowerCase()
      if (KNOWN_EXTENSIONS.has(ext)) return true
    }
    if (trimmed.startsWith('./')) return true

    const segments = trimmed.split(/[\\/]/).filter(Boolean)
    if (segments.length >= 2 && segments.every((s) => !s.includes(' '))) return true
  }

  const dotIndex = trimmed.lastIndexOf('.')
  if (dotIndex > 0 && dotIndex < trimmed.length - 1) {
    const ext = trimmed.slice(dotIndex + 1).toLowerCase()
    if (KNOWN_EXTENSIONS.has(ext) && !trimmed.includes(' ')) return true
  }

  return false
}

/**
 * Normalize a candidate path strictly inside the workspace root.
 * Returns `null` for absolute paths, home/drive/UNC prefixes, URI schemes,
 * directory-only paths, control characters, or any `..` escape above root.
 * @param {string} rawPath
 * @returns {string | null}
 */
function hasExplicitFileSignature(value) {
  const lower = value.toLowerCase()
  const baseName = lower.split(/[\\/]/).pop() ?? ''
  if (KNOWN_EXACT_FILES.has(baseName)) return true
  const dotIndex = value.lastIndexOf('.')
  if (dotIndex > 0 && dotIndex < value.length - 1) {
    const ext = value.slice(dotIndex + 1).toLowerCase()
    if (KNOWN_EXTENSIONS.has(ext)) return true
  }
  return false
}

export function normalizeWorkspaceRelativePath(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return null
  const stripped = rawPath.trim().split(/[?#]/, 1)[0]
  if (!stripped || stripped.length > 300) return null
  let decoded
  try {
    decoded = decodeURIComponent(stripped)
  } catch {
    return null
  }
  if (!decoded || decoded.length > 300) return null
  if (CONTROL_CHARS_REGEX.test(decoded) || decoded.includes('\0')) return null
  if (decoded.includes('://') || URI_SCHEME_REGEX.test(decoded)) return null
  if (WINDOWS_DRIVE_REGEX.test(decoded)) return null

  const posix = decoded.replace(/\\/g, '/')
  if (posix.startsWith('/') || posix.startsWith('~/') || posix === '~') return null
  if (posix.endsWith('/')) return null

  const stack = []
  for (const segment of posix.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (stack.length === 0) return null
      stack.pop()
      continue
    }
    stack.push(segment)
  }
  if (stack.length === 0) return null
  return stack.join('/')
}

/**
 * Resolve a clicked anchor to a workspace-contained relative path, or `null`.
 * @param {string | null | undefined} rawHref
 * @param {string | null | undefined} anchorHref
 * @param {string | null | undefined} selfOrigin
 * @returns {string | null}
 */
export function shouldInterceptWorkspaceRelativeLink(rawHref, anchorHref, selfOrigin) {
  if (typeof rawHref !== 'string') return null
  const trimmed = rawHref.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  if (trimmed.includes('://') || URI_SCHEME_REGEX.test(trimmed)) return null
  if (trimmed.startsWith('//')) return null

  const normalized = normalizeWorkspaceRelativePath(trimmed)
  // Never fall back to browser-resolved anchorHref when the raw href itself
  // escapes the workspace root (e.g. `../outside.txt`), uses an absolute/home/drive
  // prefix, or names a directory.
  if (!normalized) return null
  if (isCandidateFilePath(normalized)) return normalized

  if (typeof anchorHref === 'string' && typeof selfOrigin === 'string' && selfOrigin) {
    try {
      const resolved = new URL(anchorHref)
      const origin = new URL(selfOrigin).origin
      if (resolved.origin === origin) {
        const pathname = resolved.pathname.replace(/^\/+/, '')
        const fromOrigin = normalizeWorkspaceRelativePath(pathname)
        if (fromOrigin && isCandidateFilePath(fromOrigin) && hasExplicitFileSignature(fromOrigin)) {
          return fromOrigin
        }
      }
    } catch {
      return null
    }
  }
  return null
}

function encodeSegment(segment) {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

/**
 * Build DSH's canonical `dsh-resource://file/session/<sessionId>/<path>` URI.
 * Matches `@deepseek-ai/dsh-util-workspace-path#sessionFileAddress`.
 * @param {string} sessionId
 * @param {string} relativePath
 * @returns {string}
 */
export function buildSessionFileResourceAddress(sessionId, relativePath) {
  const normalized = String(relativePath).replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  const encodedPath = normalized.split('/').map(encodeSegment).join('/')
  return `${FILE_ADDRESS_PREFIX}session/${encodeSegment(sessionId)}/${encodedPath}`
}

function isPlainLeftClick(event) {
  return Boolean(event)
    && event.button === 0
    && !event.metaKey
    && !event.ctrlKey
    && !event.shiftKey
    && !event.altKey
}

/**
 * Install capture-phase relative workspace link interception on `doc`.
 * Routes valid workspace-contained clicks to `sidebarRight.openResource(...)`.
 * @param {Document | null | undefined} [doc]
 * @param {{
 *   selfOrigin?: string,
 *   getSidebarRight?: () => { openResource?: (address: string, options?: { replaceTab?: string }) => void } | null | undefined,
 *   getSessionId?: () => string | undefined,
 *   getReplaceablePreviewTabId?: (sessionId: string, opts?: { sidebarRight?: object | null, doc?: Document | null }) => string | undefined,
 * }} [deps]
 * @returns {() => void} idempotent disposer
 */
export function installWorkspaceLinkIntercept(doc = hostDocument(), deps = {}) {
  if (!doc || typeof doc.addEventListener !== 'function') return () => {}
  const getSelfOrigin = () => {
    if (typeof deps.selfOrigin === 'string') return deps.selfOrigin
    return doc.defaultView?.location?.origin ?? hostWindow()?.location?.origin ?? ''
  }
  const getSidebarRight = typeof deps.getSidebarRight === 'function'
    ? deps.getSidebarRight
    : () => getWorkbenchSidebarRight()
  const getSessionId = typeof deps.getSessionId === 'function'
    ? deps.getSessionId
    : () => currentSessionId()
  const getReplaceableTab = typeof deps.getReplaceablePreviewTabId === 'function'
    ? deps.getReplaceablePreviewTabId
    : defaultGetReplaceablePreviewTabId

  const onClick = (event) => {
    if (!event || event.defaultPrevented || !isPlainLeftClick(event)) return
    const target = event.target
    if (!target || typeof target.closest !== 'function') return
    const anchor = target.closest('a[href]')
    if (!anchor) return
    if (anchor.hasAttribute?.('download')) return
    if (String(anchor.getAttribute?.('target') || '').toLowerCase() === '_blank') return
    if (anchor.closest?.('[data-omnimux-no-link-intercept]')) return

    const relPath = shouldInterceptWorkspaceRelativeLink(
      anchor.getAttribute?.('href'),
      anchor.href,
      getSelfOrigin(),
    )
    if (!relPath) return

    const sidebarRight = getSidebarRight()
    const sessionId = getSessionId()
    if (!sessionId || typeof sidebarRight?.openResource !== 'function') return

    event.preventDefault?.()
    event.stopPropagation?.()
    try {
      const address = buildSessionFileResourceAddress(sessionId, relPath)
      const replaceTab = getReplaceableTab(sessionId, { sidebarRight, doc })
      if (replaceTab) {
        sidebarRight.openResource(address, { replaceTab })
      } else {
        sidebarRight.openResource(address)
      }
    } catch (error) {
      console.debug('[omnimux-workspace-link] openResource failed:', relPath, error)
    }
  }

  doc.addEventListener('click', onClick, true)
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    doc.removeEventListener('click', onClick, true)
  }
}
