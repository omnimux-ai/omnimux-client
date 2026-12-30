import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopPreferenceStore } from '../../src/desktop-preferences.ts'
import { OmniMuxUpdateCoordinator } from '../../src/omnimux-updater/coordinator.ts'
import type { UpdateArtifactRequest, UpdateHttpRequest } from '../../src/omnimux-updater/types.ts'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const TEST_KEY_PAIR = (() => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  return {
    publicKeyBase64: spki.subarray(ED25519_SPKI_PREFIX.length).toString('base64'),
    privateKey,
  }
})()
const TEST_PUBLIC_KEYS = Object.freeze({ k1: TEST_KEY_PAIR.publicKeyBase64 })

function makeSignedRequest(resolveManifest: (channel: 'stable' | 'beta') => Record<string, unknown>): UpdateHttpRequest {
  return async url => {
    const channel: 'stable' | 'beta' = url.includes('/beta.json') ? 'beta' : 'stable'
    const raw = Buffer.from(`${JSON.stringify(resolveManifest(channel))}\n`, 'utf8')
    if (url.endsWith('.sig')) {
      return Response.json({
        schemaVersion: 1,
        algorithm: 'ed25519',
        keyId: 'k1',
        signature: sign(null, raw, TEST_KEY_PAIR.privateKey).toString('base64'),
        signedAt: '2026-11-26T00:00:00.000Z',
      })
    }
    return new Response(raw, { status: 200, headers: { 'content-type': 'application/json' } })
  }
}

const roots: string[] = []
const owners: OmniMuxUpdateCoordinator[] = []

afterEach(async () => {
  for (const owner of owners.splice(0)) await owner.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function makeDmg() {
  const bytes = Buffer.alloc(1024)
  bytes.write('koly', 512)
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

function makeManifest(version: string, channel: 'stable' | 'beta', dmg: { bytes: Buffer; sha256: string }) {
  return {
    schemaVersion: 2,
    product: 'omnimux',
    channel,
    version,
    publishedAt: '2026-11-26T00:00:00.000Z',
    urgency: 'normal',
    rollout: { percentage: 100, salt: `${version}-${channel}` },
    releaseNotesUrl: `https://github.com/omnimux-ai/omnimux-client/releases/tag/v${version}`,
    notes: { zh: ['更新条目'], en: ['Update item'] },
    artifacts: {
      'darwin-arm64': {
        url: `https://dl.omnimux.ai/releases/v${version}/OmniMux-${version}-arm64.dmg`,
        sha256: dmg.sha256,
        size: dmg.bytes.byteLength,
      },
    },
  }
}

it('supports cancelling an in-progress download and returning cleanly to available', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-cancel-')); roots.push(dir)
  const dmg = makeDmg()
  const request = makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg))
  const artifactRequest: UpdateArtifactRequest = async (url, init) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(dmg.bytes.subarray(0, 128))
        init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')), { once: true })
      },
    })
    return { finalUrl: url, response: new Response(stream, { status: 200, headers: { 'content-length': '1024' } }) }
  }
  const coord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    channel: 'stable',
    userData: dir,
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request,
    artifactRequest,
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
  })
  owners.push(coord)

  const dl = coord.download()
  await vi.waitFor(() => expect(coord.snapshot().phase).toBe('downloading'))
  await coord.cancelDownload()
  await dl
  expect(coord.snapshot().phase).toBe('available')
})

it('handles user cancellation during install (active tasks warning) by staying ready', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-active-')); roots.push(dir)
  const dmg = makeDmg()
  const install = vi.fn(async () => false)
  const coord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    channel: 'stable',
    userData: dir,
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes, { status: 200 }) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install,
  })
  owners.push(coord)

  await coord.download()
  expect(coord.snapshot().phase).toBe('ready')
  await coord.install()
  expect(install).toHaveBeenCalledOnce()
  expect(coord.snapshot().phase).toBe('ready')
})

it('records post-update notice on --updated launch when version advances and supports channel switching + downgrade-safe preference storage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-post-')); roots.push(dir)
  const dmg = makeDmg()

  // First launch on 2.0.25 persists lastLaunchedVersion.
  const first = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    userData: dir,
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
  })
  owners.push(first)
  expect(await first.observeLaunchArguments(['OmniMux'])).toBe(false)

  // Upgraded launch on 2.0.26 with --updated surfaces one-time notice.
  const upgraded = new OmniMuxUpdateCoordinator({
    version: '2.0.26',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    userData: dir,
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(ch => ch === 'beta' ? makeManifest('2.0.27-beta.1', 'beta', dmg) : makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
  })
  owners.push(upgraded)
  expect(await upgraded.observeLaunchArguments(['OmniMux', '--updated'])).toBe(true)
  expect(upgraded.snapshot().justUpdatedFrom).toBe('2.0.25')
  upgraded.dismissPostUpdateNotice()
  expect(upgraded.snapshot().justUpdatedFrom).toBeUndefined()

  // Switching channel persists updateChannel ONLY to desktop-preferences-extra.json (downgrade-safe).
  const prefs = new DesktopPreferenceStore(dir)
  prefs.write({ ...prefs.read() })
  await upgraded.switchChannel('beta', ch => { prefs.writeExtra({ updateChannel: ch }) })
  expect(upgraded.snapshot()).toMatchObject({ channel: 'beta', phase: 'available', version: '2.0.27-beta.1' })
  const basePrefs = JSON.parse(await readFile(prefs.file, 'utf8')) as Record<string, unknown>
  const extraPrefs = JSON.parse(await readFile(prefs.extraFile, 'utf8')) as Record<string, unknown>
  expect('updateChannel' in basePrefs).toBe(false)
  expect(extraPrefs.updateChannel).toBe('beta')
})

it('serializes concurrent switchChannel calls so the final channel wins across disk and network', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-switch-race-')); roots.push(dir)
  const dmg = makeDmg()
  const persisted: string[] = []
  const coord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    channel: 'stable',
    userData: dir,
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(ch => ch === 'beta' ? makeManifest('2.0.27-beta.1', 'beta', dmg) : makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
  })
  owners.push(coord)

  const persist = async (ch: 'stable' | 'beta') => {
    await new Promise(resolve => setTimeout(resolve, ch === 'beta' ? 20 : 5))
    persisted.push(ch)
  }
  await Promise.all([
    coord.switchChannel('beta', persist),
    coord.switchChannel('stable', persist),
  ])
  expect(coord.activeChannel).toBe('stable')
  expect(coord.snapshot()).toMatchObject({ channel: 'stable', phase: 'available', version: '2.0.26' })
  expect(persisted.at(-1)).toBe('stable')
})

it('skips cleaning shared downloads dir in non-installable environments, cleans staged dir on PREPARE_FAILED, and supports cancel during checking/preparing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-clean-')); roots.push(dir)
  const sharedDownloads = join(dir, 'shared-downloads')
  const prodStaged = join(sharedDownloads, 'download-prod123')
  await mkdir(prodStaged, { recursive: true })
  const dmg = makeDmg()

  // Non-installable Dev instance must NOT remove sharedDownloads/download-prod123.
  const devCoord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'win32',
    executablePath: 'C:\\Dev\\OmniMux.exe',
    environment: 'dev',
    userData: join(dir, 'dev-data'),
    downloads: sharedDownloads,
    publicKeys: TEST_PUBLIC_KEYS,
    request: makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
  })
  owners.push(devCoord)
  await devCoord.check()
  expect(existsSync(prodStaged)).toBe(true)

  // Production instance cleans its staged directory when prepare fails.
  const prodUserData = join(dir, 'prod-data')
  const prodDownloads = join(dir, 'prod-downloads')
  const failingPrepare = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    userData: prodUserData,
    downloads: prodDownloads,
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes, { status: 200 }) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: async () => { throw new Error('codesign failed') },
    install: vi.fn(async () => {}),
  })
  owners.push(failingPrepare)
  await failingPrepare.download()
  expect(failingPrepare.snapshot()).toMatchObject({ phase: 'error', errorCode: 'PREPARE_FAILED' })
  const leftover = await readdir(prodDownloads)
  expect(leftover.filter(name => name.startsWith('download-'))).toEqual([])

  // cancelDownload() aborts during preparing phase cleanly.
  let prepareStarted!: () => void
  const waitPrepare = new Promise<void>(resolve => { prepareStarted = resolve })
  const cancelPreparing = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    userData: join(dir, 'cancel-prep-data'),
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg)),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes, { status: 200 }) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: async (_path, _version, _dir, signal) => {
      prepareStarted()
      await new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
      })
    },
    install: vi.fn(async () => {}),
  })
  owners.push(cancelPreparing)
  const dl = cancelPreparing.download()
  await waitPrepare
  expect(cancelPreparing.snapshot().phase).toBe('preparing')
  await cancelPreparing.cancelDownload()
  await dl
  expect(cancelPreparing.snapshot().phase).toBe('available')
})

it('supports off/auto updateMode, holds auto-restart when tasks are busy, and installs when idle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-modes-')); roots.push(dir)
  const dmg = makeDmg()
  const request = makeSignedRequest(() => makeManifest('2.0.26', 'stable', dmg))
  const artifactRequest: UpdateArtifactRequest = async url => ({ finalUrl: url, response: new Response(dmg.bytes) })

  // 1. updateMode: 'off' does not trigger background checks on start() or checkIfStale().
  vi.useFakeTimers()
  try {
    const offReq = vi.fn<UpdateHttpRequest>(request)
    const offCoord = new OmniMuxUpdateCoordinator({
      version: '2.0.25',
      platform: 'darwin',
      executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
      environment: 'production',
      updateMode: 'off',
      userData: join(dir, 'off-data'),
      arch: 'arm64',
      publicKeys: TEST_PUBLIC_KEYS,
      preflight: async () => {},
      request: offReq,
      artifactRequest,
      changed: vi.fn(),
      log: vi.fn(),
      prepare: vi.fn(async () => {}),
      install: vi.fn(async () => {}),
    })
    owners.push(offCoord)
    offCoord.start()
    offCoord.checkIfStale()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(offReq).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }

  // 2. updateMode: 'auto' silently downloads and holds restart when canAutoInstall returns false.
  const heldInstall = vi.fn(async () => {})
  const heldCoord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    updateMode: 'auto',
    userData: join(dir, 'held-data'),
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request,
    artifactRequest,
    canAutoInstall: async () => false,
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: heldInstall,
  })
  owners.push(heldCoord)
  await heldCoord.check(true)
  await vi.waitFor(() => expect(heldCoord.snapshot()).toMatchObject({ phase: 'ready', automaticInstallHeld: true }))
  expect(heldInstall).not.toHaveBeenCalled()

  // 3. updateMode: 'auto' automatically invokes install when canAutoInstall returns true.
  const autoInstall = vi.fn(async () => {})
  const autoCoord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    updateMode: 'auto',
    userData: join(dir, 'auto-data'),
    arch: 'arm64',
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request,
    artifactRequest,
    canAutoInstall: async () => true,
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: autoInstall,
  })
  owners.push(autoCoord)
  await autoCoord.check(true)
  await vi.waitFor(() => expect(autoInstall).toHaveBeenCalledOnce())
})

it('persists dismissedVersion and reassuranceSeen, clears dismissal on manual check, and re-checks on setUpdateDelayDays', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-coord-ui-prefs-')); roots.push(dir)
  const dmg = makeDmg()
  const now = Date.parse('2026-12-29T00:00:00.000Z')
  const manifest = { ...makeManifest('2.0.26', 'stable', dmg), publishedAt: '2026-12-28T00:00:00.000Z' }
  const coord = new OmniMuxUpdateCoordinator({
    version: '2.0.25',
    platform: 'darwin',
    executablePath: '/Applications/OmniMux.app/Contents/MacOS/OmniMux',
    environment: 'production',
    userData: dir,
    arch: 'arm64',
    now: () => now,
    publicKeys: TEST_PUBLIC_KEYS,
    preflight: async () => {},
    request: makeSignedRequest(() => manifest),
    artifactRequest: async url => ({ finalUrl: url, response: new Response(dmg.bytes) }),
    changed: vi.fn(),
    log: vi.fn(),
    prepare: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
  })
  owners.push(coord)

  await coord.check(true)
  expect(coord.snapshot().phase).toBe('available')
  coord.dismissUpdate('2.0.26')
  coord.markReassuranceSeen()
  expect(coord.snapshot()).toMatchObject({ dismissedVersion: '2.0.26', reassuranceSeen: true })

  // Manual check clears dismissal so the offer surfaces again.
  await coord.check(false)
  expect(coord.snapshot().dismissedVersion).toBeUndefined()

  // Increasing updateDelayDays re-checks immediately and holds the 1-day-old release.
  await coord.setUpdateDelayDays(7)
  expect(coord.snapshot().phase).toBe('current')
  expect(coord.snapshot().delayedUpdate).toMatchObject({ version: '2.0.26' })

  // Skipping delay checks immediately without altering saved delay.
  await coord.check(false, { ignoreUpdateDelay: true })
  expect(coord.snapshot().phase).toBe('available')
  expect(coord.snapshot().updateDelayDays).toBe(7)

  // Persisted reassuranceSeen survives reload.
  const persisted = JSON.parse(await readFile(join(dir, 'omnimux-updates', 'state.json'), 'utf8')) as Record<string, unknown>
  expect(persisted.reassuranceSeen).toBe(true)
})
