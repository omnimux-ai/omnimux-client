/**
 * Host-side path validation for `browser_upload`.
 *
 * Chrome attaches local paths via CDP (`DOM.setFileInputFiles`) using the
 * browser host's filesystem access, while the extension itself never reads file
 * bytes. Every path must be verified on BOTH its raw string and its
 * canonicalized `realpath` target so symlinks cannot escape into credentials,
 * keys, or host configuration directories.
 *
 * @module
 */

import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, posix, resolve } from 'node:path'

/** Maximum single-file upload size enforced on the host (50 MiB). */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

export interface UploadValidationOptions {
  /** Override home directory prefix checking (used by unit tests). */
  homeDir?: string | undefined
  /** Override DSH_HOME root for managed media allowlist checks (used by unit tests). */
  dshHome?: string | undefined
  /** Override maximum per-file byte limit (defaults to 50 MiB). */
  maxBytes?: number | undefined
}

const BLOCKED_HOME_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.dsh'])

/** Explicitly allowlisted managed media subdirectories under `$DSH_HOME/omnimux/`. */
const ALLOWED_MANAGED_MEDIA_SUBPATHS = [
  'omnimux/assets/data/files',
  'omnimux/assets/artifacts',
  'omnimux/inspirations/media',
  'omnimux/products/media',
  'omnimux/clip/exports',
  'omnimux/clip/snapshots',
  'omnimux/workflow/media',
  'omnimux/influencer/cache',
  'omnimux/influencer/uploads',
  'omnimux/influencer/outputs',
  'omnimux/tiktok-selection/assets',
  'omnimux/social/media/objects',
  'omnimux/social/media/evidence',
  'omnimux/generations',
] as const

const BLOCKED_SYSTEM_PREFIXES = [
  '/etc',
  '/private/etc',
  '/var/run',
  '/private/var/run',
] as const

const BLOCKED_EXACT_BASENAMES = new Set([
  '.env',
  '.dsh-viewer-asset-key',
  '.omnimux-video-preview-key',
  '.credentials.yaml',
  'ext-bridge-token',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
])

const BLOCKED_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx'] as const

const BLOCKED_PREFIX_BASENAMES = [
  '.env.',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'credentials',
] as const

const ALLOWED_MANAGED_MEDIA_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif', '.tiff',
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.flv',
  '.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus', '.aiff',
])

/**
 * Normalize a path for case-insensitive segment/prefix checks without following
 * symlinks (`path.resolve` collapses `.`/`..` syntactically).
 */
function normalizeForCheck(targetPath: string): string {
  const resolved = resolve(targetPath).replace(/\\/g, '/')
  return resolved.length > 1 ? resolved.replace(/\/+$/, '') : resolved
}

function isAllowedManagedMediaPath(lowerPath: string, dshHomeLowers: readonly string[]): boolean {
  for (const base of dshHomeLowers) {
    if (!base) continue
    for (const sub of ALLOWED_MANAGED_MEDIA_SUBPATHS) {
      const prefix = `${base}/${sub}/`
      if (lowerPath.startsWith(prefix)) return true
    }
  }
  return false
}

function buildDshHomeLowers(homeLowers: readonly string[], explicitDshHome: string | undefined): string[] {
  const out = new Set<string>()
  const addWithMacAlias = (raw: string) => {
    const norm = normalizeForCheck(raw).toLowerCase()
    if (!norm) return
    out.add(norm)
    if (process.platform === 'darwin') {
      if (norm.startsWith('/private/var/') || norm.startsWith('/private/tmp/')) out.add(norm.slice('/private'.length))
      else if (norm.startsWith('/var/') || norm.startsWith('/tmp/')) out.add(`/private${norm}`)
    }
  }
  if (explicitDshHome && explicitDshHome.trim()) {
    addWithMacAlias(explicitDshHome.trim())
    try {
      addWithMacAlias(realpathSync(explicitDshHome.trim()))
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.debug('[omnimux-browser] upload DSH_HOME realpath failed:', (err as NodeJS.ErrnoException)?.code ?? 'unknown')
      }
    }
  }
  for (const homeLower of homeLowers) {
    if (!homeLower) continue
    addWithMacAlias(`${homeLower}/.dsh`)
    addWithMacAlias(`${homeLower}/.omnimux`)
  }
  return [...out]
}

/** Check whether a normalized path hits any sensitive directory or filename policy. */
function isSensitiveTarget(
  candidatePath: string,
  normalizedHomeLowers: readonly string[],
  dshHomeLowers: readonly string[],
): boolean {
  const lower = normalizeForCheck(candidatePath).toLowerCase()

  // Sensitive basenames and secret extensions ALWAYS apply, even inside managed media dirs.
  const base = posix.basename(lower)
  if (BLOCKED_EXACT_BASENAMES.has(base)) return true
  for (const prefix of BLOCKED_PREFIX_BASENAMES) {
    if (base.startsWith(prefix)) return true
  }
  for (const ext of BLOCKED_EXTENSIONS) {
    if (base.endsWith(ext)) return true
  }

  // System prefixes (/etc, /private/etc, /var/run, /private/var/run).
  for (const prefix of BLOCKED_SYSTEM_PREFIXES) {
    if (lower === prefix || lower.startsWith(`${prefix}/`)) {
      return true
    }
  }

  const inAllowedManagedMedia = isAllowedManagedMediaPath(lower, dshHomeLowers)

  // Always block credential directories even if nested inside an allowlisted path.
  const segments = lower.split('/').filter(Boolean)
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i] ?? ''
    if (seg === '.ssh' || seg === '.aws' || seg === '.gnupg' || seg === '.kube' || seg === '.docker') {
      return true
    }
    if (seg === '.config' && segments[i + 1] === 'gh') {
      return true
    }
    if (seg === 'library' && segments[i + 1] === 'keychains') {
      return true
    }
  }

  if (inAllowedManagedMedia) {
    const ext = posix.extname(base)
    return !ALLOWED_MANAGED_MEDIA_EXTS.has(ext)
  }

  // Explicit custom DSH_HOME outside $HOME is blocked unless inside allowlisted media roots.
  for (const dshHomeLower of dshHomeLowers) {
    if (dshHomeLower && (lower === dshHomeLower || lower.startsWith(`${dshHomeLower}/`))) {
      return true
    }
  }

  // Home-anchored sensitive locations (check both syntactic and realpath-resolved $HOME).
  for (const normalizedHomeLower of normalizedHomeLowers) {
    if (normalizedHomeLower.length > 0 && lower.startsWith(`${normalizedHomeLower}/`)) {
      const rel = lower.slice(normalizedHomeLower.length + 1)
      const first = rel.split('/')[0] ?? ''
      if (BLOCKED_HOME_SEGMENTS.has(first) || first.startsWith('.omnimux')) {
        return true
      }
      if (rel === '.config/gh' || rel.startsWith('.config/gh/')) {
        return true
      }
      if (rel === 'library/keychains' || rel.startsWith('library/keychains/')) {
        return true
      }
    }
  }

  // Segment checks independent of $HOME (catches mounted, symlinked, or alternate user homes).
  for (const seg of segments) {
    if (seg === '.dsh' || seg.startsWith('.omnimux')) {
      return true
    }
  }

  return false
}

/**
 * Validate host paths for `browser_upload`, returning canonical `realpath`
 * entries ready for CDP attachment.
 *
 * Rejects relative paths, NUL bytes, symlinks or raw paths targeting sensitive
 * locations/files, non-regular files, and files exceeding `MAX_UPLOAD_BYTES`.
 */
export function validateUploadPaths(
  paths: readonly string[],
  options?: UploadValidationOptions,
): string[] {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error('browser_upload requires at least one file path.')
  }

  const maxBytes = options?.maxBytes ?? MAX_UPLOAD_BYTES
  const rawHome = options?.homeDir ?? homedir()
  const rawHomeLower = normalizeForCheck(rawHome).toLowerCase()
  let realHomeLower = rawHomeLower
  try {
    realHomeLower = normalizeForCheck(realpathSync(rawHome)).toLowerCase()
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.debug('[omnimux-browser] upload homeDir realpath failed:', (err as NodeJS.ErrnoException)?.code ?? 'unknown')
    }
  }
  const homeLowers = rawHomeLower === realHomeLower ? [rawHomeLower] : [rawHomeLower, realHomeLower]
  const dshHomeLowers = buildDshHomeLowers(homeLowers, options?.dshHome ?? process.env.DSH_HOME)
  const canonicalPaths: string[] = []

  for (const rawPath of paths) {
    if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.includes('\0')) {
      throw new Error('browser_upload received an invalid file path.')
    }
    if (!isAbsolute(rawPath)) {
      throw new Error(`browser_upload needs absolute paths; "${rawPath}" is relative.`)
    }
    if (isSensitiveTarget(rawPath, homeLowers, dshHomeLowers)) {
      throw new Error(`browser_upload: "${rawPath}" is blocked by upload security policy.`)
    }

    let realPath: string
    try {
      realPath = realpathSync(rawPath)
    } catch {
      throw new Error(`browser_upload: "${rawPath}" does not exist or is not readable by this host.`)
    }

    if (isSensitiveTarget(realPath, homeLowers, dshHomeLowers)) {
      throw new Error(`browser_upload: "${rawPath}" targets a location blocked by upload security policy.`)
    }

    let stats
    try {
      stats = statSync(realPath)
    } catch {
      throw new Error(`browser_upload: "${rawPath}" does not exist or is not readable by this host.`)
    }

    if (!stats.isFile()) {
      throw new Error(`browser_upload: "${rawPath}" is not a regular file.`)
    }
    if (stats.size > maxBytes) {
      const limitMb = Math.round(maxBytes / (1024 * 1024))
      throw new Error(`browser_upload: "${rawPath}" exceeds the ${limitMb} MB per-file upload limit.`)
    }

    canonicalPaths.push(realPath)
  }

  return canonicalPaths
}
