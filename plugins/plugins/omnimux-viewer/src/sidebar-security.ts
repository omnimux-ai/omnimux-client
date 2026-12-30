/**
 * Security boundary helpers shared by all sidebar preview and editor routes:
 * same-origin CSRF check, bounded JSON body reader, sensitive-path denylist,
 * symlink/ancestor checks, and session workspace-root authorization.
 * @module omnimux-viewer/sidebar-security
 */

import { lstat, realpath } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { basename, dirname, isAbsolute, join, normalize, parse, sep } from 'node:path'

export interface WorkspaceRootEntry {
  readonly host?: { readonly kind?: string; readonly id?: string }
  readonly rootDir?: string
}

export interface WorkspaceScopeLike {
  readonly roots?: readonly WorkspaceRootEntry[]
}

export interface WorkspaceFilesServiceLike {
  scopeOf?: (sessionId: string, signal?: AbortSignal) => Promise<WorkspaceScopeLike | undefined>
}

export interface SidebarAuthResult {
  readonly ok: true
  readonly processPath: string
  readonly bytes: number
  readonly mtimeMs: number
  readonly version: string
  readonly writable: boolean
}

export interface SidebarAuthFailure {
  readonly ok: false
  readonly status: number
  readonly code: string
  readonly message: string
}

export const MAX_SIDEBAR_JSON_BYTES = 8 * 1024 * 1024

function defaultPortForProtocol(protocol: string): string {
  return protocol === 'https:' ? '443' : '80'
}

/**
 * Enforce strict same-origin semantics on state-changing or sensitive POST routes.
 * Never trusts `x-forwarded-host`; rejects `same-site` and `cross-site`.
 */
export function enforceSameOriginPost(req: IncomingMessage): SidebarAuthFailure | undefined {
  const secFetchSite = String(req.headers['sec-fetch-site'] ?? '').trim().toLowerCase()
  if (secFetchSite === 'same-site' || secFetchSite === 'cross-site') {
    return { ok: false, status: 403, code: 'cross-origin-denied', message: 'Cross-site request denied' }
  }
  const rawOrigin = req.headers.origin
  if (typeof rawOrigin === 'string' && rawOrigin.trim().length > 0) {
    let originUrl: URL
    try {
      originUrl = new URL(rawOrigin)
    } catch {
      return { ok: false, status: 403, code: 'invalid-origin', message: 'Invalid Origin header' }
    }
    if (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') {
      return { ok: false, status: 403, code: 'invalid-origin', message: 'Unsupported Origin protocol' }
    }
    if (originUrl.username || originUrl.password || originUrl.pathname !== '/' || originUrl.search || originUrl.hash) {
      return { ok: false, status: 403, code: 'invalid-origin', message: 'Malformed Origin header' }
    }
    const hostHeader = String(req.headers.host ?? '').trim()
    if (!hostHeader) {
      return { ok: false, status: 403, code: 'missing-host', message: 'Missing Host header' }
    }
    let hostUrl: URL
    try {
      hostUrl = new URL(`${originUrl.protocol}//${hostHeader}`)
    } catch {
      return { ok: false, status: 403, code: 'invalid-host', message: 'Invalid Host header' }
    }
    const originPort = originUrl.port || defaultPortForProtocol(originUrl.protocol)
    const hostPort = hostUrl.port || defaultPortForProtocol(originUrl.protocol)
    if (originUrl.hostname.toLowerCase() !== hostUrl.hostname.toLowerCase() || originPort !== hostPort) {
      return { ok: false, status: 403, code: 'origin-mismatch', message: 'Origin does not match Host' }
    }
  } else if (secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    // Allow non-browser local calls only when Origin is absent and Sec-Fetch-Site is not cross-site;
    // authenticated session cookie / peer gate already ran before this helper.
  }
  return undefined
}

/**
 * Read a JSON request body enforcing both `Content-Length` and streaming byte caps.
 */
export async function readBoundedJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_SIDEBAR_JSON_BYTES,
): Promise<{ ok: true; body: Record<string, unknown> } | SidebarAuthFailure> {
  const rawLength = req.headers['content-length']
  if (typeof rawLength === 'string' && rawLength.trim() !== '') {
    const parsedLength = Number(rawLength)
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      return { ok: false, status: 400, code: 'invalid-content-length', message: 'Invalid Content-Length header' }
    }
    if (parsedLength > maxBytes) {
      return { ok: false, status: 413, code: 'payload-too-large', message: 'Request body exceeds limit' }
    }
  }
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.byteLength
      if (total > maxBytes) {
        return { ok: false, status: 413, code: 'payload-too-large', message: 'Request body exceeds limit' }
      }
      chunks.push(buf)
    }
  } catch {
    return { ok: false, status: 400, code: 'body-read-failed', message: 'Failed to read request body' }
  }
  if (total === 0) return { ok: true, body: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks, total).toString('utf8'))
  } catch {
    return { ok: false, status: 400, code: 'invalid-json', message: 'Request body must be valid JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, status: 400, code: 'invalid-json', message: 'Request body must be a JSON object' }
  }
  return { ok: true, body: parsed as Record<string, unknown> }
}

const SENSITIVE_DIR_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube'])
const SENSITIVE_EXACT_NAMES = new Set([
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.dsh-viewer-asset-key',
  'credentials',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'id_ed25519_sk',
  'id_ecdsa_sk',
])
const SENSITIVE_KEY_EXTS = ['.pem', '.p12', '.pfx', '.p8', '.jks', '.keystore', '.ppk', '.kdbx', '.key']
const TEMPLATE_SUFFIXES = ['.example', '.sample', '.template', '.dist']

function isTemplateFile(lowerName: string): boolean {
  return TEMPLATE_SUFFIXES.some(suffix => lowerName.endsWith(suffix))
}

function isInsideDir(candidate: string, dir: string): boolean {
  const normCandidate = normalize(candidate)
  const normDir = normalize(dir)
  if (normCandidate === normDir) return true
  const prefix = normDir.endsWith(sep) ? normDir : `${normDir}${sep}`
  return normCandidate.startsWith(prefix)
}

/**
 * Denylist sensitive credential, private key, keychain, env, and `$DSH_HOME` state files.
 */
export function isSensitiveFilePath(canonicalPath: string, dshHomeDir?: string): boolean {
  const norm = canonicalPath.replace(/\\/g, '/')
  const segments = norm.split('/').filter(Boolean)
  const lowerSegments = segments.map(s => s.toLowerCase())

  for (const seg of lowerSegments) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg)) return true
  }
  if (norm.toLowerCase().includes('/.docker/config.json')) return true
  if (norm.toLowerCase().includes('/library/keychains/') || norm.toLowerCase().endsWith('/library/keychains')) return true

  const fileName = lowerSegments.at(-1) ?? ''
  if (SENSITIVE_EXACT_NAMES.has(fileName)) return true
  if ((fileName === '.env' || fileName.startsWith('.env.') || fileName.endsWith('.env')) && !isTemplateFile(fileName)) {
    return true
  }
  if (!isTemplateFile(fileName) && SENSITIVE_KEY_EXTS.some(ext => fileName.endsWith(ext))) {
    return true
  }

  if (dshHomeDir && dshHomeDir.trim().length > 0) {
    const homeNorm = dshHomeDir.replace(/\\/g, '/').replace(/\/+$/, '')
    if (norm === homeNorm || norm.startsWith(`${homeNorm}/`)) {
      const rel = norm.slice(homeNorm.length + 1).toLowerCase()
      if (
        rel.startsWith('.')
        || /(?:^|\/)(?:token|secret|credential|cookie|key|auth)(?:s)?(?:[._/-]|$)/i.test(rel)
      ) {
        return true
      }
    }
  }
  return false
}

function hasInvalidPathSyntax(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0')) return true
  if (rawPath.startsWith('~')) return true
  if (/^[a-zA-Z]:[\\/]/.test(rawPath) && process.platform !== 'win32') return true
  if (!isAbsolute(rawPath)) return true
  const segments = rawPath.split(/[\\/]+/)
  if (segments.includes('..')) return true
  return false
}

async function hasSymlinkBetween(rootRaw: string, targetRaw: string): Promise<boolean> {
  const rootNorm = normalize(rootRaw)
  const targetNorm = normalize(targetRaw)
  if (!isInsideDir(targetNorm, rootNorm)) {
    const rootReal = await realpath(rootNorm)
    let cursor = targetNorm
    const parsedRoot = parse(cursor).root
    while (cursor !== rootReal && cursor !== parsedRoot) {
      const st = await lstat(cursor)
      if (st.isSymbolicLink()) return true
      const parent = dirname(cursor)
      if (parent === cursor) break
      cursor = parent
    }
    return false
  }
  let cursor = targetNorm
  while (cursor !== rootNorm) {
    const st = await lstat(cursor)
    if (st.isSymbolicLink()) return true
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return false
}

export interface AuthorizeSidebarFileInput {
  readonly sessionId: string
  readonly path: string
  readonly hostId?: string
  readonly requireWritableRoot?: boolean
  readonly dshHomeDir?: string
  readonly getWorkspaceFiles: () => WorkspaceFilesServiceLike | undefined
}

/**
 * Authorize a sidebar file operation against the Session's workspace scope.
 * Fail-closed: rejects missing services (503), unauthorized sessions (403),
 * remote hosts (400), symlinks (403/404), sensitive files (403), and writes
 * outside local authorized workspace roots (403).
 */
export async function authorizeSidebarFile(
  input: AuthorizeSidebarFileInput,
  signal?: AbortSignal,
): Promise<SidebarAuthResult | SidebarAuthFailure> {
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
  const rawPath = typeof input.path === 'string' ? input.path : ''
  if (!sessionId) {
    return { ok: false, status: 400, code: 'missing-session', message: 'Missing sessionId' }
  }
  if (input.hostId !== undefined && input.hostId !== '') {
    return { ok: false, status: 400, code: 'remote-host-unsupported', message: 'Remote host files are not supported' }
  }
  if (hasInvalidPathSyntax(rawPath)) {
    return { ok: false, status: 400, code: 'invalid-path', message: 'Path must be absolute without traversal segments' }
  }

  const workspaceFiles = input.getWorkspaceFiles()
  if (typeof workspaceFiles?.scopeOf !== 'function') {
    return { ok: false, status: 503, code: 'workspace-scope-unavailable', message: 'Workspace authorization service unavailable' }
  }
  let scope: WorkspaceScopeLike | undefined
  try {
    scope = await workspaceFiles.scopeOf(sessionId, signal)
  } catch {
    return { ok: false, status: 403, code: 'session-unauthorized', message: 'Session workspace authorization failed' }
  }
  const localRoots = (scope?.roots ?? []).filter(
    r => (r?.host === undefined || r.host.kind === 'local') && typeof r?.rootDir === 'string' && r.rootDir.length > 0,
  )
  if (localRoots.length === 0) {
    return { ok: false, status: 403, code: 'session-unauthorized', message: 'No authorized local workspace root' }
  }

  let linkStat
  try {
    linkStat = await lstat(rawPath)
  } catch {
    return { ok: false, status: 404, code: 'not-found', message: 'File not found' }
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    return { ok: false, status: 403, code: 'not-regular-file', message: 'Target must be a regular non-symlink file' }
  }

  let processPath: string
  try {
    processPath = await realpath(rawPath)
  } catch {
    return { ok: false, status: 404, code: 'not-found', message: 'File could not be resolved' }
  }

  let canonicalDshHome = input.dshHomeDir
  if (canonicalDshHome) {
    try {
      canonicalDshHome = await realpath(canonicalDshHome)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.warn('[omnimux-viewer/sidebar-security] realpath(dshHomeDir) failed:', err)
      }
    }
  }
  if (isSensitiveFilePath(processPath, canonicalDshHome) || isSensitiveFilePath(rawPath, canonicalDshHome)) {
    return { ok: false, status: 403, code: 'sensitive-path', message: 'Access to sensitive path denied' }
  }

  let writable = false
  for (const root of localRoots) {
    try {
      const rootReal = await realpath(root.rootDir!)
      if (isInsideDir(processPath, rootReal)) {
        const symlinkAncestor = await hasSymlinkBetween(root.rootDir!, rawPath).catch(() => true)
        if (!symlinkAncestor) {
          writable = true
          break
        }
      }
    } catch (err) {
      console.warn('[omnimux-viewer/sidebar-security] skipping unreadable workspace root:', err)
    }
  }

  if (input.requireWritableRoot && !writable) {
    return { ok: false, status: 403, code: 'outside-workspace-root', message: 'Editing is only allowed inside the workspace root' }
  }

  const version = `${Math.floor(linkStat.mtimeMs)}:${linkStat.size}`
  return {
    ok: true,
    processPath,
    bytes: linkStat.size,
    mtimeMs: linkStat.mtimeMs,
    version,
    writable,
  }
}

export function safeFileJoin(dir: string, fileName: string): string {
  const cleanName = basename(fileName)
  return join(dir, cleanName)
}
