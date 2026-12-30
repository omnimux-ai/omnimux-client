/** Main-process OmniMux update coordinator: polling, backoff, channel switching, cancel, and install handoff. */

import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { getOrCreateDesktopInstallationId } from '../desktop-installation-id.ts'
import { atomicJson, privateDirectory, readPrivateFile } from '../private-files.ts'
import type { UpdateArch } from '../update-arch.ts'
import { downloadOmniMuxArtifact, omnimuxInstallerFilename } from './downloader.ts'
import { checkOmniMuxManifest, OmniMuxUpdateError } from './manifest.ts'
import { OmniMuxUpdateJournal } from './journal.ts'
import { runUpdatePreflight } from './preflight.ts'
import { compareSemVer } from './semver.ts'
import type {
  NextUpdateState,
  OmniMuxUpdateChannel,
  OmniMuxUpdateEnvironment,
  OmniMuxUpdateErrorCode,
  OmniMuxUpdateMode,
  ResolvedUpdateCheck,
  UpdateArtifactRequest,
  UpdateHttpRequest,
} from './types.ts'

const INITIAL_POLL_DELAY_MS = 30_000
const NORMAL_POLL_INTERVAL_MS = 6 * 60 * 60_000
const FAILURE_BASE_BACKOFF_MS = 10 * 60_000
const POLL_JITTER_RATIO = 0.2
const NON_RETRYABLE_ERROR_CODES = new Set<OmniMuxUpdateErrorCode>([
  'SIGNATURE_INVALID',
  'UNSUPPORTED_OS',
  'APP_TRANSLOCATED',
])

function clampDelayDays(days: number): number {
  if (!Number.isFinite(days) || days <= 0) return 0
  return Math.min(90, Math.round(days))
}

interface PersistedUpdaterState {
  notifiedVersion?: string
  lastLaunchedVersion?: string
  dismissedVersion?: string
  reassuranceSeen?: boolean
  lastCheckedAt?: number
}

export interface OmniMuxUpdateCoordinatorOptions {
  readonly version: string
  readonly platform: string
  readonly executablePath: string
  readonly environment: OmniMuxUpdateEnvironment
  readonly channel?: OmniMuxUpdateChannel
  readonly updateMode?: OmniMuxUpdateMode
  readonly updateDelayDays?: number
  readonly userData: string
  readonly downloads?: string
  readonly arch?: UpdateArch
  readonly osVersion?: string
  readonly request: UpdateHttpRequest
  readonly artifactRequest: UpdateArtifactRequest
  readonly manifestBaseUrl?: string
  readonly legacyBaseUrl?: string
  readonly downloadBaseUrl?: string
  readonly allowedHosts?: readonly string[]
  readonly publicKeys?: Readonly<Record<string, string>>
  readonly requireSignature?: boolean
  readonly idleTimeoutMs?: number
  readonly maxChunkRetries?: number
  readonly retryBaseDelayMs?: number
  readonly random?: () => number
  readonly now?: () => number
  readonly preflight?: (requiredArtifactBytes: number, downloadDir: string) => Promise<void>
  readonly changed: () => void
  readonly available?: (version: string) => void
  readonly log: (error: unknown) => void
  readonly prepare: (path: string, version: string, directory: string, signal: AbortSignal, expectedSha256?: string) => Promise<void>
  /** Returns false if the user cancelled installation (e.g. active task warning); throws on install failure. */
  readonly install: () => Promise<boolean | void>
  /** Returns true when no active work blocks automatic restart after a silent background download. */
  readonly canAutoInstall?: () => Promise<boolean>
}

function legacyBucketFor(code: OmniMuxUpdateErrorCode, stage: 'check' | 'download' | 'prepare' | 'install'): NextUpdateState['error'] {
  if (stage === 'check') return 'service'
  if (stage === 'prepare') return 'prepare'
  if (stage === 'install') return 'install'
  if (code === 'PREPARE_FAILED') return 'prepare'
  if (code === 'INSTALL_FAILED' || code === 'ACTIVE_TASKS_BLOCKED') return 'install'
  return 'download'
}

function classifyError(error: unknown, fallbackCode: OmniMuxUpdateErrorCode): { code: OmniMuxUpdateErrorCode; detail?: string } {
  if (error instanceof OmniMuxUpdateError) {
    return { code: error.code, ...(error.detail === undefined ? {} : { detail: error.detail }) }
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/ENOSPC/u.test(message)) return { code: 'INSUFFICIENT_SPACE', detail: 'ENOSPC' }
  if (/EACCES|EPERM/u.test(message)) return { code: 'PERMISSION_DENIED', detail: 'EACCES' }
  return { code: fallbackCode }
}

export class OmniMuxUpdateCoordinator {
  private state: NextUpdateState
  private channel: OmniMuxUpdateChannel
  private updateMode: OmniMuxUpdateMode
  private updateDelayDays: number
  private result?: ResolvedUpdateCheck
  private operation?: Promise<void>
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private started = false
  private directory?: string
  private persisted: PersistedUpdaterState = {}
  private persistedLoaded = false
  private cacheReady?: Promise<void>
  private revision = 0
  private switchSerial = 0
  private switchQueue: Promise<void> = Promise.resolve()
  private switchInFlight = false
  private consecutiveFailures = 0
  private disposed = false
  private readonly journal: OmniMuxUpdateJournal

  constructor(private readonly options: OmniMuxUpdateCoordinatorOptions) {
    this.channel = options.channel ?? 'stable'
    this.updateMode = options.updateMode ?? 'notify'
    this.updateDelayDays = clampDelayDays(options.updateDelayDays ?? 0)
    const portable = options.environment === 'portable'
    const installable = options.environment === 'production' && ['darwin', 'win32'].includes(options.platform)
    this.journal = new OmniMuxUpdateJournal(options.userData, options.version)
    this.state = {
      phase: 'idle',
      installable,
      environment: options.environment,
      channel: this.channel,
      updateMode: this.updateMode,
      updateDelayDays: this.updateDelayDays,
      ...(portable ? { portable: true } : {}),
    }
  }

  private nowMs(): number {
    return (this.options.now ?? Date.now)()
  }

  snapshot(): NextUpdateState {
    return { ...this.state }
  }

  get activeChannel(): OmniMuxUpdateChannel {
    return this.channel
  }

  /** Apply persisted channel preference at startup before polling begins (no network check). */
  setInitialChannel(channel: OmniMuxUpdateChannel): void {
    if (this.disposed || this.operation !== undefined || this.state.phase !== 'idle') return
    if (channel === this.channel) return
    this.channel = channel
    this.state = { ...this.state, channel }
  }

  /** Apply persisted channel, update mode, and delay preferences at startup (no network check). */
  setInitialPreferences(prefs: {
    readonly channel?: OmniMuxUpdateChannel
    readonly updateMode?: OmniMuxUpdateMode
    readonly updateDelayDays?: number
  }): void {
    if (this.disposed || this.operation !== undefined || this.state.phase !== 'idle') return
    if (prefs.channel !== undefined) this.channel = prefs.channel
    if (prefs.updateMode !== undefined) this.updateMode = prefs.updateMode
    if (prefs.updateDelayDays !== undefined) this.updateDelayDays = clampDelayDays(prefs.updateDelayDays)
    this.state = {
      ...this.state,
      channel: this.channel,
      updateMode: this.updateMode,
      updateDelayDays: this.updateDelayDays,
    }
  }

  private get stateDir(): string {
    return join(this.options.userData, 'omnimux-updates')
  }

  private get legacyStateDir(): string {
    return join(this.options.userData, 'next-updates')
  }

  private get downloads(): string {
    return this.options.downloads ?? this.stateDir
  }

  private loadPersistedSync(): void {
    if (this.persistedLoaded) return
    this.persistedLoaded = true
    for (const candidate of [join(this.stateDir, 'state.json'), join(this.legacyStateDir, 'state.json')]) {
      try {
        const text = readPrivateFile(candidate, 4096)
        if (!text) continue
        const parsed = JSON.parse(text) as PersistedUpdaterState
        if (typeof parsed.notifiedVersion === 'string' && this.persisted.notifiedVersion === undefined) {
          this.persisted.notifiedVersion = parsed.notifiedVersion
        }
        if (typeof parsed.lastLaunchedVersion === 'string' && this.persisted.lastLaunchedVersion === undefined) {
          this.persisted.lastLaunchedVersion = parsed.lastLaunchedVersion
        }
        if (typeof parsed.dismissedVersion === 'string' && this.persisted.dismissedVersion === undefined) {
          this.persisted.dismissedVersion = parsed.dismissedVersion
        }
        if (typeof parsed.reassuranceSeen === 'boolean' && this.persisted.reassuranceSeen === undefined) {
          this.persisted.reassuranceSeen = parsed.reassuranceSeen
        }
        if (typeof parsed.lastCheckedAt === 'number' && Number.isFinite(parsed.lastCheckedAt) && this.persisted.lastCheckedAt === undefined) {
          this.persisted.lastCheckedAt = parsed.lastCheckedAt
        }
      } catch (error) {
        this.options.log(error)
      }
    }
    this.state = {
      ...this.state,
      ...(this.persisted.dismissedVersion === undefined ? {} : { dismissedVersion: this.persisted.dismissedVersion }),
      ...(this.persisted.reassuranceSeen === undefined ? {} : { reassuranceSeen: this.persisted.reassuranceSeen }),
      ...(this.persisted.lastCheckedAt === undefined ? {} : { lastCheckedAt: this.persisted.lastCheckedAt }),
    }
  }

  private initializeCache(): Promise<void> {
    this.loadPersistedSync()
    return this.cacheReady ??= (async () => {
      if (this.disposed) return
      privateDirectory(this.stateDir)
      // Clean leftover staging directories from earlier launches.
      // Only installable production instances touch the shared system downloads directory
      // (`%TEMP%\omnimux-updates`) so Dev/source runs never delete a concurrent staged installer.
      const dirsToClean = new Set([this.stateDir, this.legacyStateDir])
      if (this.state.installable) dirsToClean.add(this.downloads)
      for (const directory of dirsToClean) {
        if (this.disposed) return
        const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
          throw error
        })
        if (this.disposed) return
        for (const entry of entries) {
          if (entry.isDirectory() && /^download-[A-Za-z0-9]+$/u.test(entry.name)) {
            await rm(join(directory, entry.name), { recursive: true, force: true }).catch(this.options.log)
          }
        }
      }
    })()
  }

  private savePersisted(): void {
    if (this.disposed) return
    try {
      privateDirectory(this.stateDir)
      atomicJson(join(this.stateDir, 'state.json'), this.persisted)
    } catch (error) {
      this.options.log(error)
    }
  }

  /**
   * Call once on startup with `process.argv`: records current version and, when launched with
   * `--updated` after advancing from an older version, surfaces a one-time post-update notice.
   * Executes synchronously so shutdown and Safe Mode teardown never race with background I/O.
   */
  async observeLaunchArguments(argv: readonly string[]): Promise<boolean> {
    if (this.disposed) return false
    this.loadPersistedSync()
    const previous = this.persisted.lastLaunchedVersion
    const launchedAfterUpdate = argv.includes('--updated')
    this.persisted.lastLaunchedVersion = this.options.version
    this.savePersisted()

    if (launchedAfterUpdate && previous !== undefined) {
      const cmp = compareSemVer(this.options.version, previous)
      if (cmp !== null && cmp > 0) {
        this.journal.record({
          event: 'update-completed',
          channel: this.channel,
          previousVersion: previous,
          targetVersion: this.options.version,
        })
        this.set({ justUpdatedFrom: previous })
        return true
      }
    }
    return false
  }

  dismissPostUpdateNotice(): void {
    if (this.state.justUpdatedFrom === undefined) return
    this.set({ justUpdatedFrom: undefined })
  }

  /** Persist dismissal of the currently offered/failed update version so background reminders stay quiet. */
  dismissUpdate(version?: string): void {
    if (this.disposed) return
    this.loadPersistedSync()
    const target = version ?? this.state.version
    if (!target) return
    this.persisted.dismissedVersion = target
    this.savePersisted()
    this.set({ dismissedVersion: target, userInitiated: false })
  }

  /** Persist that the user has dismissed the first-time reassurance tip card. */
  markReassuranceSeen(): void {
    if (this.disposed) return
    this.loadPersistedSync()
    if (this.persisted.reassuranceSeen === true) return
    this.persisted.reassuranceSeen = true
    this.savePersisted()
    this.set({ reassuranceSeen: true })
  }

  /** Change automatic update behavior and re-arm or clear background polling. */
  async setUpdateMode(
    nextMode: OmniMuxUpdateMode,
    persist?: (mode: OmniMuxUpdateMode) => Promise<void> | void,
  ): Promise<void> {
    if (this.disposed) return
    await persist?.(nextMode)
    if (this.disposed) return
    this.updateMode = nextMode
    this.set({ updateMode: nextMode })
    if (nextMode === 'off') {
      clearTimeout(this.timer)
      this.timer = undefined
      return
    }
    if (this.started && this.timer === undefined) {
      this.schedulePoll(this.nextPollDelayMs())
    }
    if (nextMode === 'auto' && this.state.phase === 'available' && this.state.installable && !this.state.mandatory && this.operation === undefined) {
      void this.download({ automatic: true })
    }
  }

  /** Change release delay in days and re-check immediately when in a checkable phase. */
  async setUpdateDelayDays(
    days: number,
    persist?: (days: number) => Promise<void> | void,
  ): Promise<void> {
    if (this.disposed) return
    const clamped = clampDelayDays(days)
    await persist?.(clamped)
    if (this.disposed) return
    this.updateDelayDays = clamped
    this.set({ updateDelayDays: clamped })
    if (['idle', 'current', 'available', 'error'].includes(this.state.phase)) {
      await this.check(false)
    }
  }

  /** Run a background check when resuming from sleep or focusing if the last check is stale. */
  checkIfStale(): void {
    if (this.disposed || this.updateMode === 'off') return
    if (!['production', 'portable', 'linux'].includes(this.options.environment)) return
    if (this.operation !== undefined) return
    if (!['idle', 'current', 'error'].includes(this.state.phase)) return
    this.loadPersistedSync()
    const last = this.persisted.lastCheckedAt
    if (last !== undefined && this.nowMs() - last < NORMAL_POLL_INTERVAL_MS) return
    void this.check(true)
  }

  private set(patch: Partial<NextUpdateState>): void {
    if (this.disposed) return
    const next: NextUpdateState = {
      ...this.state,
      error: undefined,
      errorCode: undefined,
      errorDetail: undefined,
      failurePhase: undefined,
      retryable: undefined,
      ...patch,
      channel: this.channel,
      updateMode: this.updateMode,
      updateDelayDays: this.updateDelayDays,
    }
    if (next.justUpdatedFrom === undefined) delete next.justUpdatedFrom
    if (next.error === undefined) delete next.error
    if (next.errorCode === undefined) delete next.errorCode
    if (next.errorDetail === undefined) delete next.errorDetail
    if (next.failurePhase === undefined) delete next.failurePhase
    if (next.retryable === undefined) delete next.retryable
    if (next.delayedUpdate === undefined) delete next.delayedUpdate
    if (next.dismissedVersion === undefined) delete next.dismissedVersion
    if (next.automaticDownload === undefined) delete next.automaticDownload
    if (next.automaticInstallHeld === undefined) delete next.automaticInstallHeld
    if (next.userInitiated === undefined) delete next.userInitiated
    if (next.reassuranceSeen === undefined) delete next.reassuranceSeen
    if (next.lastCheckedAt === undefined) delete next.lastCheckedAt
    this.state = next
    this.options.changed()
  }

  private nextPollDelayMs(): number {
    const base = this.consecutiveFailures === 0
      ? NORMAL_POLL_INTERVAL_MS
      : Math.min(NORMAL_POLL_INTERVAL_MS, FAILURE_BASE_BACKOFF_MS * (2 ** Math.min(this.consecutiveFailures - 1, 10)))
    const rand = (this.options.random ?? Math.random)()
    const jittered = Math.round(base * (1 + (rand * 2 - 1) * POLL_JITTER_RATIO))
    return Math.max(60_000, Math.min(NORMAL_POLL_INTERVAL_MS, jittered))
  }

  private schedulePoll(delayMs: number): void {
    if (this.disposed || this.updateMode === 'off') return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.disposed || this.updateMode === 'off') return
      const run = ['idle', 'current', 'error'].includes(this.state.phase)
        ? this.check(true)
        : Promise.resolve()
      void run.finally(() => {
        if (!this.disposed && this.updateMode !== 'off') this.schedulePoll(this.nextPollDelayMs())
      })
    }, delayMs)
    this.timer.unref()
  }

  start(): void {
    if (this.options.environment !== 'production' && this.options.environment !== 'portable' && this.options.environment !== 'linux') {
      return
    }
    if (this.disposed) return
    this.started = true
    this.loadPersistedSync()
    void this.initializeCache().catch(this.options.log)
    if (this.updateMode === 'off' || this.timer !== undefined) return
    this.schedulePoll(INITIAL_POLL_DELAY_MS)
  }

  private run(task: (signal: AbortSignal, rev: number) => Promise<void>): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.operation !== undefined) return this.operation
    const controller = new AbortController()
    this.controller = controller
    const rev = this.revision
    const op = (async () => {
      try {
        await this.initializeCache()
        controller.signal.throwIfAborted()
        await task(controller.signal, rev)
      } catch (error) {
        if (!controller.signal.aborted && rev === this.revision && !this.disposed) {
          this.options.log(error)
          const classified = classifyError(error, 'OFFLINE')
          this.set({ phase: 'error', error: 'download', errorCode: classified.code, errorDetail: classified.detail })
        }
      }
    })().finally(() => {
      if (this.operation === op) this.operation = undefined
      if (this.controller === controller) this.controller = undefined
    })
    this.operation = op
    return op
  }

  private async query(signal: AbortSignal, manual: boolean, ignoreUpdateDelay = false): Promise<ResolvedUpdateCheck> {
    let installationId: string | undefined
    if (['production', 'portable'].includes(this.options.environment) && ['darwin', 'win32'].includes(this.options.platform)) {
      try {
        installationId = await getOrCreateDesktopInstallationId(this.options.userData)
      } catch (error) {
        this.options.log(error)
      }
    }
    return checkOmniMuxManifest({
      currentVersion: this.options.version,
      channel: this.channel,
      platform: this.options.platform,
      arch: this.options.arch,
      osVersion: this.options.osVersion,
      installationId,
      manual,
      updateDelayDays: this.updateDelayDays,
      ignoreUpdateDelay,
      now: this.nowMs(),
      request: this.options.request,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      manifestBaseUrl: this.options.manifestBaseUrl,
      legacyBaseUrl: this.options.legacyBaseUrl,
      downloadBaseUrl: this.options.downloadBaseUrl,
      allowedHosts: this.options.allowedHosts,
      publicKeys: this.options.publicKeys,
      requireSignature: this.options.requireSignature,
    })
  }

  check(background = false, options?: { readonly ignoreUpdateDelay?: boolean }): Promise<void> {
    if (this.state.phase === 'ready' || this.state.phase === 'installing') return Promise.resolve()
    let shouldAutoDownload = false
    const checkPromise = this.run(async (signal, rev) => {
      const started = performance.now()
      const manual = !background
      this.journal.record({ event: 'check-start', channel: this.channel })
      if (manual && this.persisted.dismissedVersion !== undefined) {
        this.persisted.dismissedVersion = undefined
        this.savePersisted()
      }
      this.set({
        phase: 'checking',
        userInitiated: manual,
        automaticDownload: undefined,
        automaticInstallHeld: undefined,
        delayedUpdate: undefined,
        ...(manual ? { dismissedVersion: undefined } : {}),
      })
      try {
        const result = await this.query(signal, manual, Boolean(options?.ignoreUpdateDelay))
        if (rev !== this.revision || this.disposed) return
        this.consecutiveFailures = 0
        this.result = result
        const checkedAt = this.nowMs()
        this.persisted.lastCheckedAt = checkedAt
        this.savePersisted()
        const phase = result.status === 'update-available' ? 'available' : 'current'
        shouldAutoDownload = background
          && result.status === 'update-available'
          && this.updateMode === 'auto'
          && this.state.installable
          && !result.mandatory
        this.journal.record({
          event: 'check-result',
          channel: this.channel,
          phase,
          targetVersion: result.latestVersion,
          durationMs: performance.now() - started,
        })
        this.set({
          phase,
          version: result.latestVersion,
          mandatory: result.mandatory,
          minSupportedVersion: result.minSupportedVersion,
          delayedUpdate: result.delayedUpdate,
          releaseNotes: result.notes,
          releaseNotesUrl: result.releaseNotesUrl,
          artifactSize: result.artifact && result.artifact.size > 0 ? result.artifact.size : undefined,
          userInitiated: manual,
          lastCheckedAt: checkedAt,
          automaticDownload: shouldAutoDownload ? true : undefined,
          automaticInstallHeld: undefined,
        })
        if (result.status === 'update-available' && !shouldAutoDownload) {
          if (background && result.latestVersion !== this.persisted.notifiedVersion) {
            this.persisted.notifiedVersion = result.latestVersion
            this.savePersisted()
            if (!this.disposed) this.options.available?.(result.latestVersion)
          } else if (!background && result.latestVersion !== this.persisted.notifiedVersion) {
            this.persisted.notifiedVersion = result.latestVersion
            this.savePersisted()
          }
        }
      } catch (error) {
        if (signal.aborted || rev !== this.revision || this.disposed) return
        this.consecutiveFailures += 1
        this.options.log(error)
        const classified = classifyError(error, 'OFFLINE')
        this.journal.record({
          event: 'error',
          channel: this.channel,
          phase: 'error',
          errorCode: classified.code,
          detail: classified.detail,
          durationMs: performance.now() - started,
        })
        this.set({
          phase: 'error',
          error: legacyBucketFor(classified.code, 'check'),
          errorCode: classified.code,
          errorDetail: classified.detail,
          failurePhase: 'check',
          retryable: !NON_RETRYABLE_ERROR_CODES.has(classified.code),
          userInitiated: manual,
          automaticDownload: undefined,
          // Keep existing mandatory block if already established.
          mandatory: this.state.mandatory,
        })
      }
    })
    return checkPromise.finally(() => {
      if (shouldAutoDownload && !this.disposed && this.state.phase === 'available' && this.updateMode === 'auto') {
        void this.download({ automatic: true })
      }
    })
  }

  download(downloadOptions?: { readonly automatic?: boolean }): Promise<void> {
    if (!this.state.installable) {
      const error = this.options.environment === 'dev' || this.options.environment === 'source'
        ? 'development'
        : 'unsupported'
      this.set({ phase: 'error', error, failurePhase: 'download', retryable: false })
      return Promise.resolve()
    }
    if (this.state.phase === 'ready' || this.state.phase === 'installing') return Promise.resolve()
    const automatic = downloadOptions?.automatic === true
    let autoInstallAfterReady = false
    const downloadPromise = this.run(async (signal, rev) => {
      const started = performance.now()
      let stage: 'check' | 'download' | 'prepare' = 'check'
      try {
        this.set({
          phase: 'checking',
          userInitiated: !automatic,
          automaticDownload: automatic ? true : undefined,
          automaticInstallHeld: undefined,
        })
        const result = await this.query(signal, true, !automatic)
        if (rev !== this.revision || this.disposed) return
        this.result = result
        if (result.status !== 'update-available') {
          this.set({
            phase: 'current',
            version: result.latestVersion,
            mandatory: false,
            delayedUpdate: result.delayedUpdate,
            releaseNotes: result.notes,
            releaseNotesUrl: result.releaseNotesUrl,
            automaticDownload: undefined,
          })
          return
        }
        if (result.artifact === undefined) {
          throw new OmniMuxUpdateError('MANIFEST_INVALID', 'Manifest did not include an installer artifact for this platform')
        }
        if (result.latestVersion !== this.persisted.notifiedVersion) {
          this.persisted.notifiedVersion = result.latestVersion
          this.savePersisted()
        }

        stage = 'download'
        const downloadsDir = this.downloads
        await mkdir(downloadsDir, { recursive: true, mode: 0o700 })
        if (this.options.preflight !== undefined) {
          await this.options.preflight(result.artifact.size, downloadsDir)
        } else {
          await runUpdatePreflight({
            platform: this.options.platform,
            executablePath: this.options.executablePath,
            downloadDir: downloadsDir,
            requiredArtifactBytes: result.artifact.size,
          })
        }
        if (this.directory !== undefined) {
          await rm(this.directory, { recursive: true, force: true })
        }
        const directory = this.directory = await mkdtemp(join(downloadsDir, 'download-'))
        this.journal.record({ event: 'download-start', channel: this.channel, targetVersion: result.latestVersion })
        this.set({
          phase: 'downloading',
          version: result.latestVersion,
          received: 0,
          total: result.artifact.size > 0 ? result.artifact.size : undefined,
          mandatory: result.mandatory,
          minSupportedVersion: result.minSupportedVersion,
          delayedUpdate: undefined,
          releaseNotes: result.notes,
          releaseNotesUrl: result.releaseNotesUrl,
          artifactSize: result.artifact.size > 0 ? result.artifact.size : undefined,
          userInitiated: !automatic,
          automaticDownload: automatic ? true : undefined,
        })

        const platform = this.options.platform as 'darwin' | 'win32'
        let lastProgress = 0
        const filePath = await downloadOmniMuxArtifact({
          url: result.artifact.url,
          platform,
          destinationPath: join(directory, omnimuxInstallerFilename(platform, result.latestVersion, this.options.arch)),
          expectedSha256: result.artifact.sha256,
          expectedSize: result.artifact.size > 0 ? result.artifact.size : undefined,
          request: this.options.artifactRequest,
          allowedHosts: this.options.allowedHosts,
          idleTimeoutMs: this.options.idleTimeoutMs,
          maxChunkRetries: this.options.maxChunkRetries,
          retryBaseDelayMs: this.options.retryBaseDelayMs,
          signal,
          onProgress: (received, total) => {
            if (Date.now() - lastProgress < 250 && received !== total) return
            lastProgress = Date.now()
            this.set({ received, total, automaticDownload: automatic ? true : undefined })
          },
        })
        signal.throwIfAborted()
        if (rev !== this.revision || this.disposed) return

        this.journal.record({
          event: 'download-complete',
          channel: this.channel,
          targetVersion: result.latestVersion,
          durationMs: performance.now() - started,
        })
        stage = 'prepare'
        this.set({ phase: 'preparing', automaticDownload: automatic ? true : undefined })
        await this.options.prepare(filePath, result.latestVersion, directory, signal, result.artifact.sha256)
        signal.throwIfAborted()
        if (rev !== this.revision || this.disposed) return

        this.journal.record({
          event: 'prepare-complete',
          channel: this.channel,
          targetVersion: result.latestVersion,
          durationMs: performance.now() - started,
        })
        if (automatic && this.options.canAutoInstall !== undefined) {
          const idle = await this.options.canAutoInstall().catch(() => false)
          if (rev !== this.revision || this.disposed) return
          if (idle) {
            autoInstallAfterReady = true
            this.set({ phase: 'ready', automaticDownload: true, automaticInstallHeld: undefined })
          } else {
            this.set({ phase: 'ready', automaticDownload: undefined, automaticInstallHeld: true })
          }
        } else {
          this.set({ phase: 'ready', automaticDownload: undefined, automaticInstallHeld: undefined })
        }
      } catch (error) {
        if (rev !== this.revision || this.disposed) return
        const classified = classifyError(error, stage === 'prepare' ? 'PREPARE_FAILED' : stage === 'check' ? 'OFFLINE' : 'OFFLINE')
        if (signal.aborted || classified.code === 'DOWNLOAD_ABORTED') {
          this.journal.record({ event: 'download-cancelled', channel: this.channel, targetVersion: this.state.version })
          if (this.directory !== undefined) {
            await rm(this.directory, { recursive: true, force: true }).catch(this.options.log)
            this.directory = undefined
          }
          // Return cleanly to `available` so the user can restart the download anytime.
          if (this.result?.status === 'update-available') {
            this.set({ phase: 'available', received: undefined, total: undefined, automaticDownload: undefined })
          } else {
            this.set({ phase: 'idle', received: undefined, total: undefined, automaticDownload: undefined })
          }
          return
        }
        this.options.log(error)
        if (this.directory !== undefined) {
          await rm(this.directory, { recursive: true, force: true }).catch(this.options.log)
          this.directory = undefined
        }
        this.journal.record({
          event: 'error',
          channel: this.channel,
          phase: 'error',
          targetVersion: this.state.version,
          errorCode: classified.code,
          detail: classified.detail,
          durationMs: performance.now() - started,
        })
        this.set({
          phase: 'error',
          error: legacyBucketFor(classified.code, stage),
          errorCode: classified.code,
          errorDetail: classified.detail,
          failurePhase: stage,
          retryable: !NON_RETRYABLE_ERROR_CODES.has(classified.code),
          automaticDownload: automatic ? true : undefined,
        })
      }
    })
    return downloadPromise.finally(() => {
      if (autoInstallAfterReady && !this.disposed && this.state.phase === 'ready') {
        void this.install()
      }
    })
  }

  /** Cancel an in-progress check, download, or prepare step and clean up partial files. */
  async cancelDownload(): Promise<void> {
    if (this.disposed || !['checking', 'downloading', 'preparing'].includes(this.state.phase)) return
    this.controller?.abort(new OmniMuxUpdateError('DOWNLOAD_ABORTED', 'Cancelled by user'))
    await this.operation
  }

  async install(): Promise<void> {
    if (this.disposed || this.state.phase !== 'ready') return
    this.journal.record({ event: 'install-requested', channel: this.channel, targetVersion: this.state.version })
    this.set({ phase: 'installing' })
    try {
      const proceeded = await this.options.install()
      if (proceeded === false) {
        this.set({ phase: 'ready' })
        return
      }
      this.journal.record({ event: 'install-handoff', channel: this.channel, targetVersion: this.state.version })
    } catch (error) {
      this.options.log(error)
      const classified = classifyError(error, 'INSTALL_FAILED')
      this.journal.record({
        event: 'error',
        channel: this.channel,
        phase: 'error',
        targetVersion: this.state.version,
        errorCode: classified.code,
        detail: classified.detail,
      })
      this.set({
        phase: 'error',
        error: 'install',
        errorCode: classified.code,
        errorDetail: classified.detail,
        failurePhase: 'install',
        retryable: !NON_RETRYABLE_ERROR_CODES.has(classified.code),
      })
    }
  }

  /**
   * Switch update channel, retiring any staged download from the previous channel,
   * persisting the choice via `persist`, and immediately checking the new channel.
   * Concurrent calls are serialized so the latest channel always wins across disk and network.
   */
  async switchChannel(nextChannel: OmniMuxUpdateChannel, persist?: (channel: OmniMuxUpdateChannel) => Promise<void> | void): Promise<void> {
    if (this.disposed || this.state.phase === 'installing') {
      throw new OmniMuxUpdateError('INSTALL_FAILED', 'Cannot switch update channel during installation')
    }
    if (!this.switchInFlight && nextChannel === this.channel && this.state.phase !== 'error') return
    const ticket = ++this.switchSerial
    this.switchInFlight = true
    this.revision += 1
    this.controller?.abort(new OmniMuxUpdateError('DOWNLOAD_ABORTED', 'Channel switched'))

    const run = this.switchQueue.then(async () => {
      try {
        if (this.disposed || ticket !== this.switchSerial) return
        if (this.state.phase === 'installing') {
          throw new OmniMuxUpdateError('INSTALL_FAILED', 'Cannot switch update channel during installation')
        }
        await this.operation
        if (this.disposed || ticket !== this.switchSerial) return
        await persist?.(nextChannel)
        this.channel = nextChannel
        if (this.disposed || ticket !== this.switchSerial) return
        if (this.directory !== undefined) {
          await rm(this.directory, { recursive: true, force: true }).catch(this.options.log)
          this.directory = undefined
        }
        this.result = undefined
        this.consecutiveFailures = 0
        this.journal.record({ event: 'channel-switched', channel: nextChannel })
        this.set({
          phase: 'idle',
          version: undefined,
          received: undefined,
          total: undefined,
          mandatory: false,
          minSupportedVersion: undefined,
          releaseNotes: undefined,
          releaseNotesUrl: undefined,
          artifactSize: undefined,
        })
        await this.check(false)
      } finally {
        if (ticket === this.switchSerial) this.switchInFlight = false
      }
    })
    this.switchQueue = run.catch(() => {})
    return run
  }

  async dispose(keepInstaller = false): Promise<void> {
    this.disposed = true
    clearTimeout(this.timer)
    this.controller?.abort()
    await this.operation
    await this.cacheReady?.catch(() => undefined)
    if (this.directory !== undefined && !keepInstaller) {
      await rm(this.directory, { recursive: true, force: true }).catch(this.options.log)
      this.directory = undefined
    }
  }
}
