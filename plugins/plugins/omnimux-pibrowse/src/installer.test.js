import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PINNED_UPSTREAM } from './constants.js'
import { createConfigStore } from './config-store.js'
import { createInstaller, downloadAndVerifyFile, parseHdiutilMountPoint } from './installer.js'
import { resolvePibrowsePaths } from './paths.js'

function mockFetchBytes(bytes) {
  return async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-length': String(bytes.length) }),
    body: (async function* () {
      yield bytes.subarray(0, Math.floor(bytes.length / 2))
      yield bytes.subarray(Math.floor(bytes.length / 2))
    })(),
  })
}

test('downloadAndVerifyFile succeeds on matching SHA-256 and deletes temp file on mismatch', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'pb-dl-'))
  try {
    const payload = Buffer.from('authentic-pibrowse-binary-payload')
    const expectedHash = createHash('sha256').update(payload).digest('hex')
    const dest = join(tmp, 'asset.bin')

    const progressEvents = []
    const okRes = await downloadAndVerifyFile({
      url: 'https://example.invalid/asset.bin',
      destPath: dest,
      expectedSha256: expectedHash,
      fetchImpl: mockFetchBytes(payload),
      onProgress: (p) => progressEvents.push(p),
    })
    assert.equal(okRes.sha256, expectedHash)
    assert.equal((await readFile(dest)).toString('utf8'), payload.toString('utf8'))
    assert.ok(progressEvents.length >= 1)

    const badDest = join(tmp, 'tampered.bin')
    await assert.rejects(
      () =>
        downloadAndVerifyFile({
          url: 'https://example.invalid/tampered.bin',
          destPath: badDest,
          expectedSha256: '0'.repeat(64),
          fetchImpl: mockFetchBytes(Buffer.from('tampered')),
        }),
      (err) => err.code === 'checksum-mismatch',
    )
    const files = await readdir(tmp)
    assert.equal(files.some((f) => f.includes('tampered')), false, 'tampered temp file must be removed')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('parseHdiutilMountPoint extracts mount-point from plist XML', () => {
  const xml = `<?xml version="1.0"?><plist><dict><array><dict><key>mount-point</key><string>/Volumes/PiBrowse 0.5.5</string></dict></array></dict></plist>`
  assert.equal(parseHdiutilMountPoint(xml), '/Volumes/PiBrowse 0.5.5')
})

test('extractAgentFromDmg extracts binary with 0755 and always detaches DMG even on failure', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'pb-dmg-'))
  try {
    const paths = resolvePibrowsePaths({ rootDir: join(tmp, 'root'), platform: 'darwin' })
    const configStore = createConfigStore({ configFile: paths.configFile })
    const mountDir = join(tmp, 'mounted-vol')
    const agentInDmg = join(mountDir, 'PiBrowse.app', 'Contents', 'MacOS', 'fury-agent')
    await mkdir(join(mountDir, 'PiBrowse.app', 'Contents', 'MacOS'), { recursive: true })
    await writeFile(agentInDmg, '#!/bin/sh\necho fury-agent-ok\n')

    const calls = []
    const installer = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      execFileImpl: async (file, args) => {
        calls.push([file, ...args])
        if (file === 'hdiutil' && args[0] === 'attach') {
          return {
            stdout: `<plist><dict><key>mount-point</key><string>${mountDir}</string></dict></plist>`,
            stderr: '',
          }
        }
        return { stdout: '', stderr: '' }
      },
    })

    const out = await installer.extractAgentFromDmg(
      join(tmp, 'fake.dmg'),
      PINNED_UPSTREAM.assets['darwin-arm64'].dmg.appRelativeAgentPath,
      paths.managedAgentPath,
    )
    assert.equal(out, paths.managedAgentPath)
    assert.ok(calls.some((c) => c[0] === 'hdiutil' && c[1] === 'detach' && c[2] === mountDir))

    // Failure case: missing relative binary inside mounted DMG must still detach
    calls.length = 0
    await assert.rejects(
      () => installer.extractAgentFromDmg(join(tmp, 'fake.dmg'), 'NonExistent/fury-agent', paths.managedAgentPath),
      (err) => err.code === 'install-failed',
    )
    assert.ok(calls.some((c) => c[0] === 'hdiutil' && c[1] === 'detach' && c[2] === mountDir))
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('installer blocks unsupported platforms, detects Gatekeeper SIGKILL, and clears cache safely', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'pb-inst-'))
  try {
    const paths = resolvePibrowsePaths({ rootDir: tmp, platform: 'linux' })
    const configStore = createConfigStore({ configFile: paths.configFile })
    const linuxInstaller = createInstaller({
      paths,
      configStore,
      platform: 'linux',
      arch: 'x64',
    })
    await assert.rejects(() => linuxInstaller.installAgent(), (err) => err.code === 'unsupported-platform')

    const binPath = join(tmp, 'blocked-fury-agent')
    await writeFile(binPath, '#!/bin/sh\n', { mode: 0o755 })
    const macInstaller = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      execFileImpl: async () => {
        const err = new Error('Command failed: killed')
        err.signal = 'SIGKILL'
        throw err
      },
    })
    const probe = await macInstaller.probeAgentBinary(binPath)
    assert.equal(probe.ok, false)
    assert.equal(probe.code, 'gatekeeper-blocked')
    assert.equal(probe.gatekeeperBlocked, true)

    await mkdir(join(paths.downloadsDir), { recursive: true })
    await mkdir(join(paths.dataDir, 'core'), { recursive: true })
    await mkdir(join(paths.dataDir, 'profiles', 'p1'), { recursive: true })
    await writeFile(join(paths.downloadsDir, 'old.dmg'), 'x')
    await writeFile(join(paths.dataDir, 'core', 'dummy'), 'y')
    await writeFile(join(paths.dataDir, 'profiles', 'p1', 'keep.txt'), 'keep')

    await macInstaller.clearCache()
    await assert.rejects(() => access(join(paths.dataDir, 'core', 'dummy')))
    assert.equal(await readFile(join(paths.dataDir, 'profiles', 'p1', 'keep.txt'), 'utf8'), 'keep')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('real createInstaller.installCore transitions synchronously to downloading, deduplicates concurrent calls, and handles missing agent', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'pb-core-inst-'))
  try {
    const paths = resolvePibrowsePaths({ rootDir: tmp, platform: 'darwin' })
    const configStore = createConfigStore({ configFile: paths.configFile })
    const fakeAgent = join(tmp, 'fury-agent')
    await writeFile(fakeAgent, '#!/bin/sh\necho ok\n', { mode: 0o755 })

    let fetchCalls = 0
    let releaseFetch = null
    const installer = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: () => {
        fetchCalls += 1
        return new Promise((resolve) => {
          releaseFetch = () =>
            resolve({
              ok: true,
              status: 200,
              headers: new Headers({ 'content-length': '8' }),
              body: (async function* () {
                yield Buffer.from('mismatch')
              })(),
            })
        })
      },
    })

    // 1. Calling with undefined rejects cleanly rather than throwing synchronously
    await assert.rejects(() => installer.installCore(), (err) => err.code === 'agent-not-installed')

    // 2. Synchronous transition to downloading before any microtask resolves + concurrent dedup
    const p1 = installer.installCore({ agentBinaryPath: fakeAgent })
    assert.equal(installer.getStatus().core.status, 'downloading')
    const p2 = installer.installCore({ agentBinaryPath: fakeAgent })
    assert.equal(p1, p2, 'concurrent installCore calls must share in-flight promise')

    // Wait one tick for pathAccessible -> fetchImpl
    for (let i = 0; i < 20 && !releaseFetch; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.equal(fetchCalls, 1)
    releaseFetch()

    await assert.rejects(() => p1, (err) => err.code === 'checksum-mismatch')
    assert.equal(installer.getStatus().core.status, 'error')
    assert.match(installer.getStatus().core.error, /SHA-256/)

    // 3. Missing agentBinaryPath rejects with agent-not-installed and records error status
    await assert.rejects(
      () => installer.installCore({ agentBinaryPath: join(tmp, 'does-not-exist') }),
      (err) => err.code === 'agent-not-installed',
    )
    assert.equal(installer.getStatus().core.status, 'error')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})

test('cancelInstall aborts active downloading only, cleans temp file, and resets status to idle', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'pb-cancel-'))
  try {
    const paths = resolvePibrowsePaths({ rootDir: tmp, platform: 'darwin' })
    const configStore = createConfigStore({ configFile: paths.configFile })
    const fakeAgent = join(tmp, 'fury-agent')
    await writeFile(fakeAgent, '#!/bin/sh\necho ok\n', { mode: 0o755 })

    let sawAbort = false
    let releaseSecondChunk = null
    let inExtract = false
    let releaseExtract = null

    const installer = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      fetchImpl: (_url, init) => {
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': '100' }),
          body: (async function* () {
            yield Buffer.from('chunk-1')
            await new Promise((resolve) => {
              releaseSecondChunk = resolve
              init?.signal?.addEventListener?.('abort', () => {
                sawAbort = true
                resolve()
              })
            })
            yield Buffer.from('chunk-2')
          })(),
        })
      },
      execFileImpl: async (_file, args) => {
        if (args[0] === 'install-core') {
          inExtract = true
          await new Promise((resolve) => { releaseExtract = resolve })
        }
        return { stdout: '', stderr: '' }
      },
    })

    const installPromise = installer.installCore({ agentBinaryPath: fakeAgent })
    for (let i = 0; i < 30 && !releaseSecondChunk; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.equal(installer.getStatus().core.status, 'downloading')

    const cancelRes = installer.cancelInstall('core')
    assert.equal(cancelRes.ok, true)
    assert.deepEqual(cancelRes.cancelled, ['core'])
    assert.equal(installer.getStatus().core.status, 'idle')
    assert.equal(installer.getStatus().core.error, null)
    assert.equal(sawAbort, true)

    await assert.rejects(() => installPromise, (err) => err.code === 'download-cancelled')
    assert.equal(installer.getStatus().core.status, 'idle')
    const dlFiles = await readdir(paths.downloadsDir)
    assert.equal(dlFiles.some((f) => f.includes('.part')), false, '.part file must be removed after cancel')

    // Cancelling right as download resolves must abort before entering extracting
    const lateArchive = join(paths.downloadsDir, 'late-core.tar.gz')
    await writeFile(lateArchive, 'late-archive')
    let execCalledOnCancel = 0
    let releaseLateDownload
    const lateInstaller = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      downloadFileImpl: async () => {
        await new Promise((resolve) => { releaseLateDownload = resolve })
        return { path: lateArchive, sha256: '0'.repeat(64), sizeBytes: 64 }
      },
      execFileImpl: async () => {
        execCalledOnCancel += 1
        return { stdout: '', stderr: '' }
      },
    })
    const pLate = lateInstaller.installCore({ agentBinaryPath: fakeAgent })
    for (let i = 0; i < 40 && !releaseLateDownload; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    const lateCancelRes = lateInstaller.cancelInstall('core')
    assert.deepEqual(lateCancelRes.cancelled, ['core'])
    releaseLateDownload()
    await assert.rejects(() => pLate, (err) => err.code === 'download-cancelled')
    assert.equal(execCalledOnCancel, 0, 'execFileImpl must not run after download cancellation')
    assert.equal(lateInstaller.getStatus().core.status, 'idle')
    const afterLateDlFiles = await readdir(paths.downloadsDir)
    assert.equal(afterLateDlFiles.includes('late-core.tar.gz'), false, 'resolved archive must be removed when cancelled')

    // Never cancels once status has moved into extracting
    const dummyArchive = join(paths.downloadsDir, 'core.tar.gz')
    await writeFile(dummyArchive, 'ok')
    const extractInstaller = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      downloadFileImpl: async () => ({ path: dummyArchive, sha256: '0'.repeat(64), sizeBytes: 128 }),
      execFileImpl: async (_file, args) => {
        if (args[0] === 'install-core') {
          inExtract = true
          await new Promise((resolve) => { releaseExtract = resolve })
        }
        return { stdout: '', stderr: '' }
      },
    })
    const pExtract = extractInstaller.installCore({ agentBinaryPath: fakeAgent })
    for (let i = 0; i < 40 && !inExtract; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.equal(extractInstaller.getStatus().core.status, 'extracting')
    const midExtractCancel = extractInstaller.cancelInstall('core')
    assert.deepEqual(midExtractCancel.cancelled, [])
    assert.equal(extractInstaller.getStatus().core.status, 'extracting')
    releaseExtract()
    const installedRes = await pExtract
    assert.equal(installedRes.ok, true)

    // Cancelling while agent validation fails must still resolve to cancelled/idle, never error
    const missingAgent = join(tmp, 'missing-agent-binary')
    const missingInstaller = createInstaller({ paths, configStore, platform: 'darwin', arch: 'arm64' })
    const pMissing = missingInstaller.installCore({ agentBinaryPath: missingAgent })
    assert.equal(missingInstaller.getStatus().core.status, 'downloading')
    const cancelledMissing = missingInstaller.cancelInstall('core')
    assert.deepEqual(cancelledMissing.cancelled, ['core'])
    await assert.rejects(() => pMissing, (err) => err.code === 'download-cancelled')
    assert.equal(missingInstaller.getStatus().core.status, 'idle')
    assert.equal(missingInstaller.getStatus().core.error, null)

    // Immediate retry right after cancelInstall exercises real downloadAndVerifyFile isolation and reads retry archive during extract
    let releaseFirstChunk2
    let releaseRetryExtract
    let retryExtracting = false
    let extractedContent = ''
    let dlCall = 0
    const seenDestPaths = []
    const firstBytes = Buffer.from('first-run-bytes')
    const retryBytes = Buffer.from('retry-archive-bytes')
    const firstSha = createHash('sha256').update(firstBytes).digest('hex')
    const retrySha = createHash('sha256').update(retryBytes).digest('hex')
    const retryInstaller = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      downloadFileImpl: async (dlOpts) => {
        const call = ++dlCall
        seenDestPaths.push(dlOpts.destPath)
        if (call === 1) {
          return downloadAndVerifyFile({
            ...dlOpts,
            expectedSha256: firstSha,
            fetchImpl: async () => ({
              ok: true,
              status: 200,
              headers: new Headers(),
              body: (async function* () {
                yield firstBytes.subarray(0, 5)
                await new Promise((resolve) => { releaseFirstChunk2 = resolve })
                yield firstBytes.subarray(5)
              })(),
            }),
          })
        }
        return downloadAndVerifyFile({
          ...dlOpts,
          expectedSha256: retrySha,
          fetchImpl: mockFetchBytes(retryBytes),
        })
      },
      execFileImpl: async (_file, args) => {
        if (args[0] === 'install-core') {
          retryExtracting = true
          await new Promise((resolve) => { releaseRetryExtract = resolve })
          extractedContent = await readFile(args[1], 'utf8')
        }
        return { stdout: '', stderr: '' }
      },
    })
    const pFirst = retryInstaller.installCore({ agentBinaryPath: fakeAgent })
    for (let i = 0; i < 40 && !releaseFirstChunk2; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    const cancelImmediate = retryInstaller.cancelInstall('core')
    assert.deepEqual(cancelImmediate.cancelled, ['core'])
    const pRetry = retryInstaller.installCore({ agentBinaryPath: fakeAgent })
    assert.notEqual(pRetry, pFirst, 'immediate retry after cancelInstall must start a new install promise')

    for (let i = 0; i < 40 && !retryExtracting; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.equal(retryExtracting, true, 'retry install must enter extract phase while Run 1 unwinds')

    // Unwind Run 1 while Run 2 is paused in execFileImpl
    releaseFirstChunk2()
    await assert.rejects(() => pFirst, (err) => err.code === 'download-cancelled')

    // Complete Run 2 extraction and prove Run 1 did NOT delete Run 2's archive
    releaseRetryExtract()
    const retryOut = await pRetry
    assert.equal(retryOut.ok, true)
    assert.equal(extractedContent, 'retry-archive-bytes')
    assert.equal(seenDestPaths.length, 2)
    assert.notEqual(seenDestPaths[0], seenDestPaths[1], 'each attempt must use a distinct download archive path')
    assert.equal(retryInstaller.getStatus().core.status, 'installed')
    const leftoverFiles = await readdir(paths.downloadsDir)
    assert.deepEqual(
      leftoverFiles.filter((f) => f.startsWith('run-') || f.includes('.part.')),
      [],
      'no run-* archives or .part.* files may remain after cancel+retry',
    )

    // Post-rename final-archive unwind of Run A must NOT delete Run B's archive during Run B's extraction
    let releaseRunA
    let releaseRunBExtract
    let inRunBExtract = false
    let runBContent = ''
    let dlCall2 = 0
    const seenPaths2 = []
    const postRenameInstaller = createInstaller({
      paths,
      configStore,
      platform: 'darwin',
      arch: 'arm64',
      downloadFileImpl: async (dlOpts) => {
        const call = ++dlCall2
        seenPaths2.push(dlOpts.destPath)
        if (call === 1) {
          await writeFile(dlOpts.destPath, 'run-a-renamed-archive')
          await new Promise((resolve) => { releaseRunA = resolve })
          return { path: dlOpts.destPath, sha256: '0'.repeat(64), sizeBytes: 21 }
        }
        await writeFile(dlOpts.destPath, 'run-b-bytes')
        return { path: dlOpts.destPath, sha256: '0'.repeat(64), sizeBytes: 11 }
      },
      execFileImpl: async (_file, args) => {
        if (args[0] === 'install-core') {
          inRunBExtract = true
          await new Promise((resolve) => { releaseRunBExtract = resolve })
          runBContent = await readFile(args[1], 'utf8')
        }
        return { stdout: '', stderr: '' }
      },
    })
    const pRunA = postRenameInstaller.installCore({ agentBinaryPath: fakeAgent })
    for (let i = 0; i < 40 && !releaseRunA; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.deepEqual(postRenameInstaller.cancelInstall('core').cancelled, ['core'])
    const pRunB = postRenameInstaller.installCore({ agentBinaryPath: fakeAgent })
    for (let i = 0; i < 40 && !inRunBExtract; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.equal(inRunBExtract, true)
    releaseRunA()
    await assert.rejects(() => pRunA, (err) => err.code === 'download-cancelled')
    await assert.rejects(() => access(seenPaths2[0]))

    releaseRunBExtract()
    const runBOut = await pRunB
    assert.equal(runBOut.ok, true)
    assert.equal(runBContent, 'run-b-bytes')
    assert.notEqual(seenPaths2[0], seenPaths2[1])
    const postLeftover = await readdir(paths.downloadsDir)
    assert.deepEqual(
      postLeftover.filter((f) => f.startsWith('run-') || f.includes('.part.')),
      [],
      'no run-* archives or .part.* files may remain after post-rename cancel+retry',
    )
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})
