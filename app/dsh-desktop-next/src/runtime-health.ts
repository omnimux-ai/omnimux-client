/** Atomic, zero-secret Desktop runtime health & plugin fingerprint manifest writer. */
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DesktopReleaseChannel } from './product-identity.ts'
import { atomicJson, readPrivateFile } from './private-files.ts'

export const RUNTIME_HEALTH_FILENAME = 'runtime-health.json'
export const RUNTIME_HEALTH_SCHEMA_VERSION = 1 as const

export type RuntimeHealthStatus = 'starting' | 'host-ready' | 'ready' | 'error' | 'exiting'

export interface RuntimeHealthPluginRecord {
  readonly name: string
  readonly version: string | null
  readonly entry: string | null
  readonly entrySha256: string | null
  readonly clientEntry: string | null
  readonly clientSha256: string | null
  readonly mtimeSec: number | null
}

export interface RuntimeHealthManifestV1 {
  readonly schemaVersion: typeof RUNTIME_HEALTH_SCHEMA_VERSION
  readonly status: RuntimeHealthStatus
  readonly releaseChannel: DesktopReleaseChannel
  readonly appVersion: string
  readonly dshVersion: string | null
  readonly pid: number
  readonly processStartedAt: string
  readonly processStartEpochSec: number
  readonly hostPid: number | null
  readonly profile: string
  readonly hostPhase: string
  readonly hostReadyAt: string | null
  readonly rendererHealthy: boolean
  readonly firstPaintAt: string | null
  readonly bootErrorCount: number
  readonly lastError: string | null
  readonly safeMode: boolean
  readonly recoveryMode: boolean
  readonly plugins: readonly RuntimeHealthPluginRecord[]
  readonly updatedAt: string
}

const MAX_PLUGIN_FILE_BYTES = 16 * 1024 * 1024
const MAX_PLUGIN_JSON_BYTES = 256 * 1024
const MAX_MTIME_SCAN_FILES = 2000
const MAX_SANITIZED_ERROR_CHARS = 160
const SAFE_PLUGIN_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu
const CLIENT_ENTRY_CANDIDATES = ['lib/client.js', 'dist/client.js'] as const
const HOST_ENTRY_CANDIDATES = ['src/index.js', 'lib/index.js', 'dist/index.js'] as const
const MTIME_SCAN_DIRS = ['src', 'lib', 'dist'] as const

/** Collapse errors into a single bounded line free of URLs, tokens, and filesystem paths. */
export function sanitizeHealthError(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '')
  let text = raw.replaceAll(/\s+/gu, ' ').trim()
  if (!text) return 'Unknown error'
  text = text.replaceAll(/(?:https?|wss?):\/\/[^\s,;:'")]+/giu, '[redacted-url]')
  text = text.replaceAll(/\bBearer\s+[A-Za-z0-9._~+/=-]+/giu, 'Bearer [redacted]')
  text = text.replaceAll(
    /\b(token|cookie|set-cookie|authorization|password|secret|api[-_]?key|access[-_]?key)\s*([:=])\s*([^\s,;]+)/giu,
    '$1$2[redacted]',
  )
  text = text.replaceAll(/(?:\/(?:Users|home|private|var|tmp|opt|Volumes)|[A-Za-z]:\\)[^\s,;:'")]+/gu, '[redacted-path]')
  if (text.length <= MAX_SANITIZED_ERROR_CHARS) return text
  return `${text.slice(0, MAX_SANITIZED_ERROR_CHARS - 1).replace(/[\uD800-\uDBFF]$/u, '')}…`
}

function isSafePluginPackageName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.includes('..') || name.includes('\\') || !SAFE_PLUGIN_NAME.test(name)) {
    return false
  }
  return !name.split('/').some(segment => !segment || segment === '.' || segment === '..')
}

function isWithinDirectory(rootDir: string, candidatePath: string): boolean {
  const rel = relative(rootDir, candidatePath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..')
}

function safeRegularFileInside(rootDir: string, relPath: string, maxBytes: number): { path: string; size: number; mtimeMs: number } | undefined {
  const cleanRel = relPath.replace(/^\.\//u, '').trim()
  if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\\') || isAbsolute(cleanRel)) return undefined
  const resolved = resolve(rootDir, cleanRel)
  if (!isWithinDirectory(rootDir, resolved)) return undefined
  try {
    const info = lstatSync(resolved)
    if (!info.isFile() || info.isSymbolicLink() || info.size > maxBytes) return undefined
    return { path: resolved, size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    return undefined
  }
}

function sha256RegularFile(rootDir: string, relPath: string): string | null {
  const file = safeRegularFileInside(rootDir, relPath, MAX_PLUGIN_FILE_BYTES)
  if (!file) return null
  try {
    return createHash('sha256').update(readFileSync(file.path)).digest('hex')
  } catch {
    return null
  }
}

function normalizeRelativeEntry(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.replace(/^\.\//u, '').trim()
  if (!clean || clean.includes('..') || clean.includes('\\') || isAbsolute(clean)) return null
  return clean
}

function collectPluginMtimeSec(realPkgDir: string, extraRelFiles: readonly (string | null)[]): number | null {
  let newestMs = 0
  let visited = 0
  for (const rel of ['package.json', ...extraRelFiles]) {
    if (!rel) continue
    const file = safeRegularFileInside(realPkgDir, rel, MAX_PLUGIN_FILE_BYTES)
    if (file && file.mtimeMs > newestMs) newestMs = file.mtimeMs
  }
  const stack = MTIME_SCAN_DIRS
    .map(dir => resolve(realPkgDir, dir))
    .filter(dir => {
      if (!isWithinDirectory(realPkgDir, dir)) return false
      try {
        const info = lstatSync(dir)
        return info.isDirectory() && !info.isSymbolicLink()
      } catch {
        return false
      }
    })
  while (stack.length > 0 && visited < MAX_MTIME_SCAN_FILES) {
    const current = stack.pop()!
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (visited >= MAX_MTIME_SCAN_FILES) break
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue
      const full = join(current, entry.name)
      if (!isWithinDirectory(realPkgDir, full)) continue
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        visited += 1
        try {
          const info = lstatSync(full)
          if (info.mtimeMs > newestMs) newestMs = info.mtimeMs
        } catch {
          continue
        }
      }
    }
  }
  return newestMs > 0 ? Math.floor(newestMs / 1000) : null
}

function inspectInstalledPlugin(profileDir: string, name: string): RuntimeHealthPluginRecord | undefined {
  if (!isSafePluginPackageName(name)) return undefined
  const nodeModulesPath = join(profileDir, 'node_modules', ...name.split('/'))
  let realPkgDir: string
  try {
    realPkgDir = realpathSync(nodeModulesPath)
    if (!statSync(realPkgDir).isDirectory()) return undefined
  } catch {
    return undefined
  }

  let pkg: { version?: unknown; main?: unknown } = {}
  const pkgFile = safeRegularFileInside(realPkgDir, 'package.json', MAX_PLUGIN_JSON_BYTES)
  if (!pkgFile) return undefined
  try {
    const parsed = JSON.parse(readFileSync(pkgFile.path, 'utf8')) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      pkg = parsed as { version?: unknown; main?: unknown }
    }
  } catch {
    return undefined
  }

  const version = typeof pkg.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null
  const declaredMain = normalizeRelativeEntry(pkg.main)
  const entry = (declaredMain && safeRegularFileInside(realPkgDir, declaredMain, MAX_PLUGIN_FILE_BYTES) ? declaredMain : null)
    ?? HOST_ENTRY_CANDIDATES.find(candidate => safeRegularFileInside(realPkgDir, candidate, MAX_PLUGIN_FILE_BYTES) !== undefined)
    ?? null
  const entrySha256 = entry ? sha256RegularFile(realPkgDir, entry) : null
  const clientEntry = CLIENT_ENTRY_CANDIDATES.find(candidate => safeRegularFileInside(realPkgDir, candidate, MAX_PLUGIN_FILE_BYTES) !== undefined)
    ?? null
  const clientSha256 = clientEntry ? sha256RegularFile(realPkgDir, clientEntry) : null
  const mtimeSec = collectPluginMtimeSec(realPkgDir, [entry, clientEntry])

  return { name, version, entry, entrySha256, clientEntry, clientSha256, mtimeSec }
}

/** Collect deterministic, non-sensitive version, SHA-256, and mtime records for plugins in a profile. */
export function collectProfilePluginFingerprints(profileDir: string): readonly RuntimeHealthPluginRecord[] {
  if (!profileDir) return []
  let rawPackage: string | undefined
  try {
    rawPackage = readPrivateFile(join(profileDir, 'package.json'), MAX_PLUGIN_JSON_BYTES)
  } catch {
    return []
  }
  if (!rawPackage) return []

  let parsed: {
    dsh?: { profile?: { bundles?: unknown } }
    dependencies?: Record<string, unknown>
    optionalDependencies?: Record<string, unknown>
  }
  try {
    const candidate = JSON.parse(rawPackage) as unknown
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return []
    parsed = candidate as typeof parsed
  } catch {
    return []
  }

  const names = new Set<string>()
  const bundles = parsed.dsh?.profile?.bundles
  if (Array.isArray(bundles)) {
    for (const bundle of bundles) {
      if (isSafePluginPackageName(bundle)) names.add(bundle)
    }
  }
  for (const depMap of [parsed.dependencies, parsed.optionalDependencies]) {
    if (!depMap || typeof depMap !== 'object' || Array.isArray(depMap)) continue
    for (const name of Object.keys(depMap)) {
      if ((name === 'omnimux' || name.startsWith('omnimux-')) && isSafePluginPackageName(name)) {
        names.add(name)
      }
    }
  }

  const records: RuntimeHealthPluginRecord[] = []
  for (const name of [...names].sort()) {
    const record = inspectInstalledPlugin(profileDir, name)
    if (record) records.push(record)
  }
  return records
}

export interface DesktopRuntimeHealthWriterOptions {
  readonly home: string
  readonly releaseChannel: DesktopReleaseChannel
  readonly appVersion: string
  readonly dshVersion?: string | null
  readonly pid?: number
  readonly processStartedAt?: Date
  readonly now?: () => Date
  readonly warn?: (message: string) => void
  readonly collectPlugins?: (profileDir: string) => readonly RuntimeHealthPluginRecord[]
  readonly writeManifest?: (filePath: string, snapshot: RuntimeHealthManifestV1) => void
}

export interface RuntimeHealthStartupInput {
  readonly profile: string
  readonly profileDir?: string
  readonly safeMode?: boolean
  readonly recoveryMode?: boolean
  readonly hostPhase?: string
  readonly hostPid?: number | null
}

export interface RuntimeHealthHostPhaseInput {
  readonly profile?: string
  readonly profileDir?: string
  readonly hostPhase: string
  readonly hostPid?: number | null
  readonly safeMode?: boolean
  readonly recoveryMode?: boolean
  readonly error?: unknown
}

/** Tracks Desktop main/Host/renderer readiness and persists `runtime-health.json` atomically. */
export class DesktopRuntimeHealthWriter {
  readonly filePath: string
  private readonly releaseChannel: DesktopReleaseChannel
  private readonly appVersion: string
  private readonly dshVersion: string | null
  private readonly pid: number
  private readonly processStartedAt: string
  private readonly processStartEpochSec: number
  private readonly now: () => Date
  private readonly warn: (message: string) => void
  private readonly collectPlugins: (profileDir: string) => readonly RuntimeHealthPluginRecord[]
  private readonly writeManifest: (filePath: string, snapshot: RuntimeHealthManifestV1) => void

  private status: RuntimeHealthStatus = 'starting'
  private hostPid: number | null = null
  private profile = 'default'
  private hostPhase = 'starting'
  private hostReadyAt: string | null = null
  private rendererHealthy = false
  private firstPaintAt: string | null = null
  private bootErrorCount = 0
  private lastError: string | null = null
  private safeMode = false
  private recoveryMode = false
  private plugins: readonly RuntimeHealthPluginRecord[] = []
  private exiting = false

  constructor(options: DesktopRuntimeHealthWriterOptions) {
    this.filePath = join(options.home, RUNTIME_HEALTH_FILENAME)
    this.releaseChannel = options.releaseChannel
    this.appVersion = options.appVersion
    this.dshVersion = options.dshVersion ?? null
    this.pid = options.pid ?? process.pid
    this.now = options.now ?? (() => new Date())
    const startedMs = options.processStartedAt !== undefined
      ? options.processStartedAt.getTime()
      : Math.max(0, this.now().getTime() - Math.floor(process.uptime() * 1000))
    const startedDate = new Date(startedMs)
    this.processStartedAt = startedDate.toISOString()
    this.processStartEpochSec = Math.floor(startedMs / 1000)
    this.warn = options.warn ?? (() => {})
    this.collectPlugins = options.collectPlugins ?? collectProfilePluginFingerprints
    this.writeManifest = options.writeManifest ?? atomicJson
  }

  snapshot(): RuntimeHealthManifestV1 {
    return {
      schemaVersion: RUNTIME_HEALTH_SCHEMA_VERSION,
      status: this.status,
      releaseChannel: this.releaseChannel,
      appVersion: this.appVersion,
      dshVersion: this.dshVersion,
      pid: this.pid,
      processStartedAt: this.processStartedAt,
      processStartEpochSec: this.processStartEpochSec,
      hostPid: this.hostPid,
      profile: this.profile,
      hostPhase: this.hostPhase,
      hostReadyAt: this.hostReadyAt,
      rendererHealthy: this.rendererHealthy,
      firstPaintAt: this.firstPaintAt,
      bootErrorCount: this.bootErrorCount,
      lastError: this.lastError,
      safeMode: this.safeMode,
      recoveryMode: this.recoveryMode,
      plugins: this.plugins,
      updatedAt: this.now().toISOString(),
    }
  }

  recordStartup(input: RuntimeHealthStartupInput): RuntimeHealthManifestV1 | undefined {
    this.profile = input.profile
    this.safeMode = input.safeMode ?? false
    this.recoveryMode = input.recoveryMode ?? false
    this.hostPhase = input.hostPhase ?? 'starting'
    this.hostPid = input.hostPid ?? null
    if (!this.safeMode && input.profileDir) {
      this.plugins = this.collectPlugins(input.profileDir)
    } else if (this.safeMode) {
      this.plugins = []
    }
    this.refreshStatus()
    return this.persist()
  }

  recordHostPhase(input: RuntimeHealthHostPhaseInput): RuntimeHealthManifestV1 | undefined {
    const profileChanged = input.profile !== undefined && input.profile !== this.profile
    const wasHostReady = this.hostPhase === 'ready'
    if (input.profile !== undefined) this.profile = input.profile
    if (input.safeMode !== undefined) this.safeMode = input.safeMode
    if (input.recoveryMode !== undefined) this.recoveryMode = input.recoveryMode
    this.hostPhase = input.hostPhase
    if (input.hostPid !== undefined) this.hostPid = input.hostPid

    if (input.error !== undefined) {
      this.bootErrorCount += 1
      this.lastError = sanitizeHealthError(input.error)
    }

    if (input.hostPhase === 'ready') {
      if (this.hostReadyAt === null) this.hostReadyAt = this.now().toISOString()
      if (!this.safeMode && input.profileDir && (profileChanged || !wasHostReady || this.plugins.length === 0)) {
        this.plugins = this.collectPlugins(input.profileDir)
      }
    } else if (profileChanged && !this.safeMode && input.profileDir) {
      this.plugins = this.collectPlugins(input.profileDir)
    }

    this.refreshStatus()
    return this.persist()
  }

  recordRendererHealthy(): RuntimeHealthManifestV1 | undefined {
    this.rendererHealthy = true
    if (this.firstPaintAt === null) this.firstPaintAt = this.now().toISOString()
    this.refreshStatus()
    return this.persist()
  }

  recordRendererFailure(detail: unknown): RuntimeHealthManifestV1 | undefined {
    this.rendererHealthy = false
    this.bootErrorCount += 1
    this.lastError = sanitizeHealthError(detail)
    this.refreshStatus('error')
    return this.persist()
  }

  recordExiting(): RuntimeHealthManifestV1 | undefined {
    this.exiting = true
    this.status = 'exiting'
    return this.persist()
  }

  private refreshStatus(forcedErrorStatus?: 'error'): void {
    if (this.exiting) {
      this.status = 'exiting'
      return
    }
    if (forcedErrorStatus === 'error' || this.recoveryMode || this.hostPhase === 'error' || this.hostPhase === 'recovery') {
      this.status = 'error'
      return
    }
    if (this.hostPhase === 'ready' && this.rendererHealthy) {
      this.status = 'ready'
      return
    }
    if (this.hostPhase === 'ready') {
      this.status = 'host-ready'
      return
    }
    this.status = 'starting'
  }

  private persist(): RuntimeHealthManifestV1 | undefined {
    const snap = this.snapshot()
    try {
      this.writeManifest(this.filePath, snap)
      return snap
    } catch (error) {
      this.warn(`dsh-desktop-next: failed to write ${RUNTIME_HEALTH_FILENAME}: ${sanitizeHealthError(error)}`)
      return undefined
    }
  }
}
