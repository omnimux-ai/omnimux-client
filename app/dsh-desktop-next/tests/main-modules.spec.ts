/** Direct unit tests for the acyclic modules extracted from main.ts. */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PREFERENCES, type DesktopState } from '../src/desktop-contract.ts'
import type { NextDesktopRuntime } from '../src/desktop-runtime.ts'
import { DESKTOP_RELEASE_IDENTITIES } from '../src/product-identity.ts'
import { removeTemporaryDirectory } from './support/temporary-directory.ts'

const electronMock = vi.hoisted(() => {
  const beforeQuitListeners: Array<(event: { preventDefault: () => void }) => void> = []
  return {
    beforeQuitListeners,
    showMessageBox: vi.fn(async () => ({ response: 1, checkboxChecked: false })),
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined as string | undefined })),
    showErrorBox: vi.fn(),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] })),
    openExternal: vi.fn(async () => {}),
    appQuit: vi.fn(),
    appExit: vi.fn(),
    appRelaunch: vi.fn(),
    onceWillQuit: vi.fn(),
    getAllWindows: vi.fn((): Array<{ isVisible: () => boolean }> => []),
    clipboardWriteText: vi.fn(),
    reset() {
      beforeQuitListeners.length = 0
      this.showMessageBox.mockReset().mockResolvedValue({ response: 1, checkboxChecked: false })
      this.showSaveDialog.mockReset().mockResolvedValue({ canceled: true, filePath: undefined })
      this.showErrorBox.mockReset()
      this.showOpenDialog.mockReset().mockResolvedValue({ canceled: true, filePaths: [] })
      this.openExternal.mockReset().mockResolvedValue(undefined)
      this.appQuit.mockReset()
      this.appExit.mockReset()
      this.appRelaunch.mockReset()
      this.onceWillQuit.mockReset()
      this.getAllWindows.mockReset().mockReturnValue([])
      this.clipboardWriteText.mockReset()
    },
  }
})

vi.mock('electron', () => ({
  app: {
    quit: electronMock.appQuit,
    exit: electronMock.appExit,
    relaunch: electronMock.appRelaunch,
    focus: vi.fn(),
    on: (event: string, listener: (e: { preventDefault: () => void }) => void) => {
      if (event === 'before-quit') electronMock.beforeQuitListeners.push(listener)
    },
    once: electronMock.onceWillQuit,
  },
  BrowserWindow: {
    getAllWindows: electronMock.getAllWindows,
  },
  clipboard: {
    writeText: electronMock.clipboardWriteText,
  },
  dialog: {
    showMessageBox: electronMock.showMessageBox,
    showSaveDialog: electronMock.showSaveDialog,
    showErrorBox: electronMock.showErrorBox,
    showOpenDialog: electronMock.showOpenDialog,
  },
  shell: {
    openExternal: electronMock.openExternal,
    openPath: vi.fn(async () => ''),
    showItemInFolder: vi.fn(),
  },
}))

import { createCommandDispatcher } from '../src/main/commands.ts'
import { createDataDirectoryFlows } from '../src/main/data-directory-flows.ts'
import { rememberDataDirectory } from '../src/data-directory.ts'
import { createMainDialogs } from '../src/main/dialogs.ts'
import { createDisplaylessLifecycle } from '../src/main/displayless-lifecycle.ts'
import { createRecoveryController } from '../src/main/recovery-actions.ts'
import { createShutdownController } from '../src/main/shutdown.ts'

function createDialogsStub(language: () => string = () => 'en') {
  return createMainDialogs({
    getLanguage: language,
    getWindows: () => [],
    showWindow: vi.fn(),
    isQuitting: () => false,
    isBusy: () => false,
    program: '/tmp/app',
    getUpdateSnapshot: () => ({ phase: 'idle', installable: false, channel: 'stable', environment: 'source' }),
    downloadUpdate: vi.fn(),
    warn: vi.fn(),
  })
}

function createRuntimeStub(overrides: Record<string, unknown> = {}): NextDesktopRuntime {
  const diagnosticRecords: unknown[] = []
  return {
    selected: 'desktop',
    safeMode: false,
    recoveryMode: false,
    busy: false,
    actionFailure: '',
    requiresGracefulUpdateShutdown: false,
    preferences: { ...DEFAULT_PREFERENCES },
    backend: { host: undefined, state: { phase: 'ready' }, stop: vi.fn(async () => {}) },
    profiles: {
      directory: (name: string) => `/tmp/profiles/${name}`,
      onboardingRequired: vi.fn(() => false),
      finishOnboarding: vi.fn(),
      selectable: vi.fn(() => true),
      create: vi.fn(),
      select: vi.fn(),
      features: vi.fn(() => ({ remoteControl: false, market: false })),
      setFeatures: vi.fn(),
      recover: vi.fn(async () => '/tmp/backup'),
      accountSetupPending: vi.fn(() => false),
      computerUseEnabled: vi.fn(() => false),
      dismissAccountSetup: vi.fn(),
    },
    recovery: {
      bundles: vi.fn(() => []),
      checkpoints: vi.fn(() => []),
      repairBackup: vi.fn(() => null),
      find: vi.fn(() => undefined),
      restore: vi.fn(async () => {}),
      setBundleSelected: vi.fn(async () => {}),
      backup: vi.fn(() => ''),
      factoryReset: vi.fn(() => ''),
      latest: vi.fn(() => null),
      repairGlobalPatch: vi.fn(),
      removeProfile: vi.fn(),
      directory: '/tmp/recovery',
    },
    diagnostics: {
      file: '/tmp/desktop.log',
      append: vi.fn(),
      flush: vi.fn(),
      hostChunk: vi.fn(),
      record: vi.fn((entry: unknown) => diagnosticRecords.push(entry)),
      operation: vi.fn(() => vi.fn()),
      begin: vi.fn(() => false),
      end: vi.fn(),
      pendingOperations: vi.fn(() => []),
      snapshot: vi.fn(() => ''),
    },
    memory: { start: vi.fn(), stop: vi.fn(), settle: vi.fn(), incident: vi.fn() },
    start: vi.fn(async () => {}),
    restart: vi.fn(async (change: () => Promise<void> | void) => { await change() }),
    close: vi.fn(async () => {}),
    report: vi.fn(),
    failureReportFile: vi.fn(async () => undefined),
    writePreferences: vi.fn(),
    applyPreferences: vi.fn(async () => {}),
    saveStartupTimeout: vi.fn(),
    saveAppIcon: vi.fn(),
    saveUpdateChannel: vi.fn(),
    browserLinks: vi.fn(() => ({ localUrl: null, lanUrls: [] })),
    browserLink: vi.fn(() => 'http://127.0.0.1:4312'),
    resolveBrowserLink: vi.fn(() => 'http://127.0.0.1:4312'),
    state: vi.fn(() => ({ phase: 'ready', failure: '' })),
    ...overrides,
  } as unknown as NextDesktopRuntime
}

const tempRoots: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  electronMock.reset()
  while (tempRoots.length > 0) {
    await removeTemporaryDirectory(tempRoots.pop()!)
  }
})

beforeEach(() => {
  electronMock.reset()
})

describe('main/dialogs module', () => {
  it('resolves bilingual copy and selects first live window with shell preference', async () => {
    let language = 'zh-CN'
    let quitting = false
    const shown: unknown[] = []
    const destroyedShell = { isDestroyed: () => true } as unknown as Electron.BrowserWindow
    const liveMain = { isDestroyed: () => false } as unknown as Electron.BrowserWindow
    const downloadUpdate = vi.fn()
    let snapshot: {
      phase: 'available'
      version: string
      installable: boolean
      portable?: boolean
      releaseNotesUrl?: string
      channel: 'stable'
      environment: 'production' | 'portable'
      checkedAt: string
    } = {
      phase: 'available',
      version: '2.1.0',
      installable: false,
      portable: true,
      releaseNotesUrl: 'https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.1.0',
      channel: 'stable',
      environment: 'portable',
      checkedAt: '2026-12-14T00:00:00Z',
    }
    const dialogs = createMainDialogs({
      getLanguage: () => language,
      getWindows: () => [destroyedShell, liveMain],
      showWindow: w => shown.push(w),
      isQuitting: () => quitting,
      isBusy: () => false,
      program: '/Applications/OmniMux.app',
      getUpdateSnapshot: () => snapshot,
      downloadUpdate,
      warn: vi.fn(),
    })

    expect(dialogs.language()).toBe('zh')
    expect(dialogs.t('中文', 'English')).toBe('中文')
    language = 'en-US'
    expect(dialogs.language()).toBe('en')
    expect(dialogs.t('中文', 'English')).toBe('English')

    expect(dialogs.raiseDialogOwner()).toBe(liveMain)
    expect(shown).toEqual([liveMain])

    electronMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
    quitting = true
    expect(await dialogs.confirmed('Proceed?')).toBe(false)

    quitting = false
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'linux' })
      electronMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
      await dialogs.promptAvailableUpdate()
      expect(electronMock.openExternal).toHaveBeenCalledWith('https://github.com/omnimux-ai/omnimux-client/releases/tag/v2.1.0')
      expect(downloadUpdate).not.toHaveBeenCalled()

      Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'darwin' })
      snapshot = { ...snapshot, installable: true, portable: false, environment: 'production' }
      electronMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
      await dialogs.promptAvailableUpdate()
      expect(downloadUpdate).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })
})

describe('main/displayless-lifecycle module', () => {
  it('handles safe mode rejection, onboarding completion, announcement dedup, and stop reporting', async () => {
    const runtime = createRuntimeStub({
      safeMode: true,
      browserLinks: vi.fn(() => ({ localUrl: 'http://127.0.0.1:4400/?token=abc', lanUrls: [] })),
    })
    const dialogs = createDialogsStub()
    let onboarding = true
    const quitWithoutConfirmation = vi.fn()
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)

    try {
      const lifecycle = createDisplaylessLifecycle({
        displayless: true,
        runtime,
        dialogs,
        isOnboarding: () => onboarding,
        setOnboarding: v => { onboarding = v },
        isQuitting: () => false,
        quitWithoutConfirmation,
      })

      lifecycle.start()
      expect(lifecycle.hasFailed()).toBe(true)
      expect(quitWithoutConfirmation).toHaveBeenCalledOnce()

      const readyRuntime = createRuntimeStub({
        safeMode: false,
        browserLinks: vi.fn(() => ({ localUrl: 'http://127.0.0.1:4400/?token=abc', lanUrls: [] })),
      })
      vi.mocked(readyRuntime.profiles.onboardingRequired).mockReturnValue(true)
      const readyLifecycle = createDisplaylessLifecycle({
        displayless: true,
        runtime: readyRuntime,
        dialogs,
        isOnboarding: () => onboarding,
        setOnboarding: v => { onboarding = v },
        isQuitting: () => false,
        quitWithoutConfirmation,
      })
      readyLifecycle.start()
      expect(readyRuntime.profiles.finishOnboarding).toHaveBeenCalledWith('desktop')
      expect(onboarding).toBe(false)
      expect(readyRuntime.writePreferences).toHaveBeenCalledWith(expect.objectContaining({
        browserAccess: true,
        networkExposure: 'loopback',
      }))
      expect(readyRuntime.start).toHaveBeenCalledOnce()

      readyLifecycle.announce()
      readyLifecycle.announce()
      expect(stdoutWrite).toHaveBeenCalledTimes(1)
      readyLifecycle.announce(true)
      expect(stdoutWrite).toHaveBeenCalledTimes(2)

      vi.mocked(readyRuntime.failureReportFile).mockResolvedValueOnce('/tmp/failure-report.json')
      readyLifecycle.stop()
      expect(readyLifecycle.hasFailed()).toBe(true)
      await vi.waitFor(() => expect(quitWithoutConfirmation).toHaveBeenCalledTimes(2))
    } finally {
      stdoutWrite.mockRestore()
      stderrWrite.mockRestore()
    }
  })
})

describe('main/recovery-actions module', () => {
  it('validates recovery mode & bundle names and persists recovery configuration actions', async () => {
    const runtime = createRuntimeStub({ recoveryMode: false, safeMode: false })
    const dialogs = createDialogsStub()
    const controller = createRecoveryController({
      home: '/tmp/home',
      runtime,
      dialogs,
      prepareHostEnvironment: vi.fn(async () => {}),
      getDiagnosticsFile: () => undefined,
      getRecoveryStopping: () => undefined,
      changeDataDirectory: vi.fn(async () => {}),
      setRelaunch: vi.fn(),
      quitWithoutConfirmation: vi.fn(),
    })

    await expect(controller.handleRecoveryAction({ action: 'automatic-port' })).rejects.toThrow('Open recovery before changing its configuration')

    runtime.recoveryMode = true
    await controller.handleRecoveryAction({ action: 'automatic-port' })
    expect(runtime.writePreferences).toHaveBeenCalledWith(expect.objectContaining({ port: 0 }))
    expect(controller.getNotice()?.title).toBe('Automatic port set')

    await controller.handleRecoveryAction({ action: 'host-startup-timeout', id: '120' })
    expect(runtime.saveStartupTimeout).toHaveBeenCalledWith(120)
    expect(controller.getNotice()?.tone).toBe('success')

    vi.mocked(runtime.recovery.bundles).mockReturnValueOnce([
      { bundleId: 'b1', packageName: '../bad-name', status: 'disabled', owner: 'profile', action: 'uninstall', toggle: 'enable' },
    ])
    await expect(controller.handleRecoveryAction({ action: 'preview-enable', id: 'b1' })).rejects.toThrow('This plugin cannot be changed')
  })
})

describe('main/commands module', () => {
  it('deduplicates concurrent restart requests and runs postCommand after clearing busy', async () => {
    const runtime = createRuntimeStub()
    runtime.actionFailure = 'stale failure'
    const dialogs = createDialogsStub()
    let resolveConfirm!: (value: boolean) => void
    const confirmQuit = vi.fn(() => new Promise<boolean>(resolve => { resolveConfirm = resolve }))
    const quitWithoutConfirmation = vi.fn()
    const dispatcher = createCommandDispatcher({
      root: '/tmp/root',
      home: '/tmp/home',
      version: '1.0.0',
      displayless: false,
      runtime,
      dialogs,
      updates: {
        snapshot: () => ({ phase: 'idle', installable: false, channel: 'stable', environment: 'source' }),
        check: vi.fn(async () => {}),
        download: vi.fn(async () => {}),
        cancelDownload: vi.fn(),
        install: vi.fn(async () => {}),
        switchChannel: vi.fn(),
        setUpdateMode: vi.fn(),
        setUpdateDelayDays: vi.fn(),
        dismissUpdate: vi.fn(),
        markReassuranceSeen: vi.fn(),
        dismissPostUpdateNotice: vi.fn(),
        confirmUpdateWork: vi.fn(),
      },
      state: () => ({} as DesktopState),
      confirmQuit,
      prepareHostEnvironment: vi.fn(async () => {}),
      openMain: vi.fn(),
      reloadMain: vi.fn(async () => {}),
      openControls: vi.fn(),
      closeShellWindow: vi.fn(),
      hideShellWindow: vi.fn(),
      getMainWindow: () => undefined,
      getShellWindow: () => undefined,
      stopRendererRecovery: vi.fn(),
      getRecoveryStopping: () => undefined,
      updateWindowMaterials: vi.fn(),
      isQuitting: () => false,
      isOnboarding: () => false,
      setOnboarding: vi.fn(),
      getWindowsLanguage: () => 'en',
      refreshNative: vi.fn(),
      setRelaunch: vi.fn(),
      quitWithoutConfirmation,
      handleRecoveryAction: vi.fn(async () => {}),
      restoreCheckpoint: vi.fn(async () => {}),
      changeDataDirectory: vi.fn(async () => {}),
      backupDataDirectory: vi.fn(async () => {}),
      setDiagnosticsFile: vi.fn(),
    })

    await expect(dispatcher.command(null)).rejects.toThrow('Invalid Next command')
    const p1 = dispatcher.command({ type: 'restart-app' })
    const p2 = dispatcher.command({ type: 'restart-app' })
    expect(confirmQuit).toHaveBeenCalledOnce()
    expect(runtime.actionFailure).toBe('')
    expect(runtime.busy).toBe(true)
    resolveConfirm(false)
    await Promise.all([p1, p2])
    expect(runtime.busy).toBe(false)
    expect(quitWithoutConfirmation).not.toHaveBeenCalled()

    const exportDir = mkdtempSync(join(tmpdir(), 'dsh-ca-export-'))
    tempRoots.push(exportDir)
    const certPath = join(exportDir, 'omnimux-ca.crt')
    ;(runtime as unknown as { lan?: { caCertificate?: string } }).lan = { caCertificate: 'CERT-DATA' }
    let busyDuringPostCommand: boolean | undefined
    electronMock.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: certPath })
    electronMock.showMessageBox.mockImplementationOnce(async () => {
      busyDuringPostCommand = runtime.busy
      return { response: 1, checkboxChecked: false }
    })
    await dispatcher.command({ type: 'export-ca' })
    await vi.waitFor(() => expect(busyDuringPostCommand).toBe(false))
  })
})

describe('main/shutdown module', () => {
  it('handles cancelled quit reopening and refuses update installer launch on graceful teardown timeout', async () => {
    const runtime = createRuntimeStub({
      requiresGracefulUpdateShutdown: true,
      backend: { host: {}, state: { phase: 'ready' }, stop: vi.fn(async () => {}) },
    })
    const dialogs = createDialogsStub()
    const openMain = vi.fn()
    const confirmQuit = vi.fn(async () => false)
    const launchUpdateInstaller = vi.fn(async () => {})
    vi.mocked(runtime.close).mockImplementation(() => new Promise<void>(() => {}))

    const shutdown = createShutdownController({
      ownsInstance: true,
      displayless: false,
      safeModeRequested: false,
      safeElectronData: '/tmp/safe',
      runtime,
      dialogs,
      confirmQuit,
      disposeQuitConfirmation: vi.fn(),
      stopRendererRecovery: vi.fn(),
      stopRendererEvidence: vi.fn(),
      persistMainWindowStateIfLive: vi.fn(),
      hideAllWindows: vi.fn(),
      getAllManagedWindows: () => [],
      isTrayAvailable: () => false,
      openMain,
      closeNative: vi.fn(),
      closePlatformLogin: vi.fn(),
      disposePlatformView: vi.fn(async () => {}),
      disposeUpdates: vi.fn(async () => {}),
      launchUpdateInstaller,
      disposeRecoveryRunner: vi.fn(async () => {}),
      disposeFileDrag: () => undefined,
      isDisplaylessFailed: () => false,
    })

    shutdown.installBeforeQuitHandler()
    const beforeQuit = electronMock.beforeQuitListeners[0]!
    const preventDefault = vi.fn()
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'linux' })
      beforeQuit({ preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(confirmQuit).toHaveBeenCalledOnce())
      await vi.waitFor(() => expect(openMain).toHaveBeenCalledOnce())
    } finally {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }

    vi.useFakeTimers()
    shutdown.setInstallingUpdate(true)
    beforeQuit({ preventDefault: vi.fn() })
    await vi.advanceTimersByTimeAsync(22_000)
    expect(launchUpdateInstaller).not.toHaveBeenCalled()
    expect(electronMock.showErrorBox).toHaveBeenCalledOnce()
    expect(electronMock.appRelaunch).toHaveBeenCalledOnce()
    expect(electronMock.appExit).toHaveBeenCalledExactlyOnceWith(1)
  })
})

describe('main/data-directory-flows module', () => {
  it('skips prompt in safe mode, writes stderr notice in displayless mode, and forgets default desktop choice', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'dsh-data-flows-'))
    tempRoots.push(tempDir)
    const home = join(tempDir, 'current-home')
    const previousHome = join(tempDir, 'previous-home')
    const locationRoot = join(tempDir, 'location-root')
    mkdirSync(home, { recursive: true })
    mkdirSync(previousHome, { recursive: true })
    mkdirSync(locationRoot, { recursive: true })
    const locationFile = join(locationRoot, 'desktop-next-location.json')
    writeFileSync(locationFile, JSON.stringify({ home }))
    writeFileSync(join(previousHome, 'desktop-next.json'), JSON.stringify({}))
    rememberDataDirectory(locationRoot, previousHome)

    const runtime = createRuntimeStub()
    const dialogs = createDialogsStub()
    let dataSource: 'desktop' | 'environment' | 'default' = 'desktop'
    const safeFlows = createDataDirectoryFlows({
      home,
      environmentHome: undefined,
      locationRoot,
      locationFile,
      dataLocation: { home, fallback: home, source: 'desktop' },
      identity: DESKTOP_RELEASE_IDENTITIES.stable,
      program: '/tmp/app',
      safeModeRequested: true,
      displayless: false,
      runtime,
      dialogs,
      getDataSource: () => dataSource,
      setDataSource: next => { dataSource = next },
      getMainWindow: () => undefined,
      stopRendererRecovery: vi.fn(),
      getRecoveryStopping: () => undefined,
      reloadMain: vi.fn(async () => {}),
      setRelaunch: vi.fn(),
      quitWithoutConfirmation: vi.fn(),
    })

    expect(await safeFlows.confirmDataDirectory()).toBe(true)
    expect(electronMock.showMessageBox).not.toHaveBeenCalled()

    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      const displaylessFlows = createDataDirectoryFlows({
        home,
        environmentHome: undefined,
        locationRoot,
        locationFile,
        dataLocation: { home, fallback: home, source: 'desktop' },
        identity: DESKTOP_RELEASE_IDENTITIES.stable,
        program: '/tmp/app',
        safeModeRequested: false,
        displayless: true,
        runtime,
        dialogs,
        getDataSource: () => dataSource,
        setDataSource: next => { dataSource = next },
        getMainWindow: () => undefined,
        stopRendererRecovery: vi.fn(),
        getRecoveryStopping: () => undefined,
        reloadMain: vi.fn(async () => {}),
        setRelaunch: vi.fn(),
        quitWithoutConfirmation: vi.fn(),
      })

      expect(await displaylessFlows.confirmDataDirectory()).toBe(true)
      expect(stderrWrite).toHaveBeenCalledOnce()

      await displaylessFlows.changeDataDirectory(true)
      expect(existsSync(locationFile)).toBe(false)
      expect(dataSource).toBe('default')
    } finally {
      stderrWrite.mockRestore()
    }
  })
})
