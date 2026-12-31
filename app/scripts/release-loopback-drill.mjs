#!/usr/bin/env node
/**
 * Zero-sudo, headless loopback update drill exercising the real OmniMux desktop
 * updater modules (`manifest.ts` + `downloader.ts`) against an ephemeral
 * `127.0.0.1` HTTP server implementing GET, HEAD, and byte-range (206) replies.
 *
 * Verifies 7 end-to-end release invariants without modifying `/etc/hosts`,
 * System Keychain, or any live CDN endpoint:
 *   1. beta-same-artifact-promotion
 *   2. stable-canary-rollout-monotonic
 *   3. tampered-manifest-signature-rejected
 *   4. tampered-artifact-checksum-rejected
 *   5. mandatory-floor-and-critical-urgency
 *   6. stop-bleed-feed-rollback
 *   7. forward-fix-supersedes-rollback
 *
 * Usage:
 *   node scripts/release-loopback-drill.mjs [--dir <artifacts-dir> --version <x.y.z>] [--json]
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { downloadOmniMuxArtifact } from '../dsh-desktop-next/src/omnimux-updater/downloader.ts'
import {
  checkOmniMuxManifest,
  rolloutBucket,
} from '../dsh-desktop-next/src/omnimux-updater/manifest.ts'
import { buildManifestV2 } from './build-release-metadata.mjs'
import { generateEd25519KeyPair, signManifestBytes } from './sign-release-manifest.mjs'
import {
  assertMonotonicRollout,
  assertStopBleedRollback,
  parseVersion,
} from './verify-version-advance.mjs'

const DRILL_ORIGIN = 'https://dl.omnimux.ai'

/** Minimal synthetic DMG buffer (>3 KiB) carrying a valid 512-byte `koly` trailer so Range downloads trigger. */
function syntheticDmgBuffer(tag) {
  const payload = Buffer.alloc(2560, 0x41)
  payload.write(`omnimux-drill-dmg:${tag}\n`, 0, 'utf8')
  const trailer = Buffer.alloc(512, 0)
  trailer.write('koly', 0, 'ascii')
  return Buffer.concat([payload, trailer])
}

/** Minimal synthetic Windows PE buffer carrying valid `MZ` and `PE\0\0` headers. */
function syntheticExeBuffer(tag) {
  const header = Buffer.alloc(128, 0)
  header.write('MZ', 0, 'ascii')
  header.writeUInt32LE(0x40, 0x3c)
  Buffer.from([0x50, 0x45, 0x00, 0x00]).copy(header, 0x40)
  const payload = Buffer.from(`omnimux-drill-exe:${tag}\n`, 'utf8')
  return Buffer.concat([header, payload])
}

function stepSemVerDown(version) {
  const parsed = parseVersion(version)
  if (parsed.prerelease.length > 0) {
    throw new Error(`drill candidate version must be plain SemVer x.y.z (received ${version})`)
  }
  if (parsed.patch > 0) return `${String(parsed.major)}.${String(parsed.minor)}.${String(parsed.patch - 1)}`
  if (parsed.minor > 0) return `${String(parsed.major)}.${String(parsed.minor - 1)}.99`
  if (parsed.major > 0) return `${String(parsed.major - 1)}.99.99`
  throw new Error(`drill candidate version ${version} has no strictly older SemVer patch`)
}

function stepSemVerUp(version) {
  const parsed = parseVersion(version)
  if (parsed.prerelease.length > 0) {
    throw new Error(`drill candidate version must be plain SemVer x.y.z (received ${version})`)
  }
  return `${String(parsed.major)}.${String(parsed.minor)}.${String(parsed.patch + 1)}`
}

function signJson(obj, privateKeyBase64, keyId = 'k1') {
  const raw = Buffer.from(`${JSON.stringify(obj, null, 2)}\n`, 'utf8')
  const sig = signManifestBytes(raw, { privateKey: privateKeyBase64, keyId })
  return { raw, sigRaw: Buffer.from(`${JSON.stringify(sig, null, 2)}\n`, 'utf8'), sig }
}

function findIdsForBucket(salt, predicate) {
  let enrolledId = ''
  let deferredId = ''
  for (let i = 0; i < 50_000 && (!enrolledId || !deferredId); i += 1) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
    const hit = predicate(rolloutBucket(id, salt))
    if (hit && !enrolledId) enrolledId = id
    if (!hit && !deferredId) deferredId = id
  }
  if (!enrolledId || !deferredId) {
    throw new Error(`could not deterministically partition rollout IDs for salt ${salt}`)
  }
  return { enrolledId, deferredId }
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function stageFixtureVersion({ root, version, useRealDir, realDir }) {
  const versionDir = join(root, `v${version}`)
  mkdirSync(versionDir, { recursive: true })
  const names = {
    arm64: `OmniMux-${version}-arm64.dmg`,
    x64: `OmniMux-${version}-x64.dmg`,
    win: `OmniMux-${version}-x64-Setup.exe`,
  }
  const buffers = {}
  if (useRealDir) {
    for (const [key, name] of Object.entries(names)) {
      const candidate = join(realDir, name)
      if (!existsSync(candidate)) {
        throw new Error(`candidate artifact missing in ${realDir}: ${name}`)
      }
      const data = readFileSync(candidate)
      writeFileSync(join(versionDir, name), data)
      buffers[key] = data
    }
  } else {
    buffers.arm64 = syntheticDmgBuffer(`${version}-arm64`)
    buffers.x64 = syntheticDmgBuffer(`${version}-x64`)
    buffers.win = syntheticExeBuffer(`${version}-win`)
    writeFileSync(join(versionDir, names.arm64), buffers.arm64)
    writeFileSync(join(versionDir, names.x64), buffers.x64)
    writeFileSync(join(versionDir, names.win), buffers.win)
  }
  return { versionDir, names, buffers }
}

/**
 * Run all 7 headless loopback update scenarios using the real desktop updater.
 * @param {{ dir?: string, version?: string }} [options]
 */
export async function runReleaseLoopbackDrill(options = {}) {
  const startedAt = Date.now()
  const candidateVersion = options.version ? options.version.replace(/^v/, '') : '2.0.45'
  parseVersion(candidateVersion)
  const useRealDir = options.dir !== undefined
  const realDir = useRealDir ? resolve(options.dir) : undefined
  if (useRealDir && !existsSync(realDir)) {
    throw new Error(`drill artifacts directory does not exist: ${realDir}`)
  }

  // Derive version sequence: vOld < v0 < v1 (candidate) < v2 (forward fix).
  const v1 = candidateVersion
  const v0 = stepSemVerDown(v1)
  const vOld = stepSemVerDown(v0)
  const v2 = stepSemVerUp(v1)

  const workRoot = mkdtempSync(join(tmpdir(), 'omnimux-loopback-drill-'))
  const downloadsDir = join(workRoot, 'downloads')
  mkdirSync(downloadsDir, { recursive: true })

  const keys = generateEd25519KeyPair()
  const publicKeys = { k1: keys.publicKeyBase64 }

  const routes = new Map()
  let tamperArtifactPath = null

  const scenarios = []
  let server
  let rangeRequestsServed = 0
  try {
    server = createServer((req, res) => {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const entry = routes.get(parsedUrl.pathname)
      if (!entry) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
        return
      }
      let body = entry.body
      if (tamperArtifactPath === parsedUrl.pathname && body.length > 0) {
        body = Buffer.from(body)
        body[Math.floor(body.length / 2)] ^= 0xff
      }
      const headers = {
        'content-type': entry.contentType,
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
        ...(entry.etag ? { etag: entry.etag } : {}),
      }
      const rangeHeader = req.headers.range
      const ifRange = req.headers['if-range']
      const ifRangeMatches = !ifRange || !entry.etag || ifRange === entry.etag
      if (ifRangeMatches && typeof rangeHeader === 'string' && /^bytes=(\d+)-(\d*)$/u.test(rangeHeader)) {
        const [, rawStart, rawEnd] = /^bytes=(\d+)-(\d*)$/u.exec(rangeHeader)
        const start = Number(rawStart)
        const end = rawEnd === '' ? body.length - 1 : Math.min(Number(rawEnd), body.length - 1)
        if (start >= body.length || start > end) {
          res.writeHead(416, { ...headers, 'content-range': `bytes */${String(body.length)}` })
          res.end()
          return
        }
        rangeRequestsServed += 1
        const slice = body.subarray(start, end + 1)
        res.writeHead(206, {
          ...headers,
          'content-length': String(slice.length),
          'content-range': `bytes ${String(start)}-${String(end)}/${String(body.length)}`,
        })
        res.end(req.method === 'HEAD' ? undefined : slice)
        return
      }
      res.writeHead(200, { ...headers, 'content-length': String(body.length) })
      res.end(req.method === 'HEAD' ? undefined : body)
    })

    await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
    const port = server.address().port
    const loopbackBase = `http://127.0.0.1:${String(port)}`

    // Production HTTPS + allowlist stay enabled inside manifest.ts / downloader.ts;
    // only the transport maps `https://dl.omnimux.ai/*` onto the loopback socket.
    const loopbackFetch = async (url, init = {}) => {
      const parsed = new URL(url)
      if (parsed.origin !== DRILL_ORIGIN) {
        throw new Error(`drill transport blocked unexpected origin ${parsed.origin}`)
      }
      return fetch(`${loopbackBase}${parsed.pathname}${parsed.search}`, {
        ...init,
        redirect: 'manual',
      })
    }
    const loopbackArtifactFetch = async (url, init = {}) => {
      const response = await loopbackFetch(url, init)
      return { response, finalUrl: url }
    }

    const serveManifest = (channel, raw, sigRaw) => {
      routes.set(`/api/desktop/v2/${channel}.json`, { body: raw, contentType: 'application/json; charset=utf-8' })
      routes.set(`/api/desktop/v2/${channel}.json.sig`, { body: sigRaw, contentType: 'application/json; charset=utf-8' })
    }

    const serveVersionArtifacts = (version, staged) => {
      routes.set(`/releases/v${version}/${staged.names.arm64}`, {
        body: staged.buffers.arm64,
        contentType: 'application/octet-stream',
        etag: `"${sha256Hex(staged.buffers.arm64)}"`,
      })
      routes.set(`/releases/v${version}/${staged.names.x64}`, {
        body: staged.buffers.x64,
        contentType: 'application/octet-stream',
        etag: `"${sha256Hex(staged.buffers.x64)}"`,
      })
      routes.set(`/releases/v${version}/${staged.names.win}`, {
        body: staged.buffers.win,
        contentType: 'application/octet-stream',
        etag: `"${sha256Hex(staged.buffers.win)}"`,
      })
    }

    const runScenario = async (id, fn) => {
      const t0 = Date.now()
      try {
        const detail = await fn()
        scenarios.push({ id, ok: true, durationMs: Date.now() - t0, detail })
      } catch (error) {
        scenarios.push({
          id,
          ok: false,
          durationMs: Date.now() - t0,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const stagedV0 = stageFixtureVersion({ root: workRoot, version: v0, useRealDir: false })
    const stagedV1 = stageFixtureVersion({ root: workRoot, version: v1, useRealDir, realDir })
    const stagedV2 = stageFixtureVersion({ root: workRoot, version: v2, useRealDir: false })

    serveVersionArtifacts(v0, stagedV0)
    serveVersionArtifacts(v1, stagedV1)
    serveVersionArtifacts(v2, stagedV2)

    const v0StableBuilt = buildManifestV2(stagedV0.versionDir, {
      version: v0,
      channel: 'stable',
      baseUrl: DRILL_ORIGIN,
      rolloutPercentage: 100,
      publishedAt: '2026-12-28T00:00:00.000Z',
    }).manifestV2
    const v0StableSigned = signJson(v0StableBuilt, keys.privateKeyBase64)

    const v1BetaBuilt = buildManifestV2(stagedV1.versionDir, {
      version: v1,
      channel: 'beta',
      baseUrl: DRILL_ORIGIN,
      rolloutPercentage: 100,
      publishedAt: '2026-12-29T00:00:00.000Z',
    }).manifestV2
    const v1BetaSigned = signJson(v1BetaBuilt, keys.privateKeyBase64)

    const v1StableRollout10 = buildManifestV2(stagedV1.versionDir, {
      version: v1,
      channel: 'stable',
      baseUrl: DRILL_ORIGIN,
      rolloutPercentage: 10,
      publishedAt: '2026-12-29T01:00:00.000Z',
    }).manifestV2
    const v1Stable10Signed = signJson(v1StableRollout10, keys.privateKeyBase64)

    const v1StableRollout100 = {
      ...v1StableRollout10,
      rollout: { ...v1StableRollout10.rollout, percentage: 100 },
    }
    const v1Stable100Signed = signJson(v1StableRollout100, keys.privateKeyBase64)

    const v2StableBuilt = buildManifestV2(stagedV2.versionDir, {
      version: v2,
      channel: 'stable',
      baseUrl: DRILL_ORIGIN,
      rolloutPercentage: 100,
      publishedAt: '2026-12-30T00:00:00.000Z',
    }).manifestV2
    const v2StableSigned = signJson(v2StableBuilt, keys.privateKeyBase64)

    // 1. Same plain SemVer artifact promoted to beta before stable.
    await runScenario('beta-same-artifact-promotion', async () => {
      serveManifest('stable', v0StableSigned.raw, v0StableSigned.sigRaw)
      serveManifest('beta', v1BetaSigned.raw, v1BetaSigned.sigRaw)

      const betaCheck = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'beta',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        manual: true,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(betaCheck.status, 'update-available')
      assert.equal(betaCheck.latestVersion, v1)
      assert.equal(betaCheck.channel, 'beta')
      assert.equal(betaCheck.artifact.sha256, sha256Hex(stagedV1.buffers.arm64))

      const stableCheck = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(stableCheck.status, 'up-to-date')

      const destPath = join(downloadsDir, stagedV1.names.arm64)
      const rangeBefore = rangeRequestsServed
      const chunkBytes = Math.max(1024, Math.ceil(betaCheck.artifact.size / 3))
      await downloadOmniMuxArtifact({
        url: betaCheck.artifact.url,
        platform: 'darwin',
        destinationPath: destPath,
        expectedSha256: betaCheck.artifact.sha256,
        expectedSize: betaCheck.artifact.size,
        request: loopbackArtifactFetch,
        parallel: { minBytes: 1024, chunkBytes, concurrency: 2 },
      })
      assert.ok(rangeRequestsServed > rangeBefore, 'expected HTTP 206 Range download requests to be exercised')
      assert.equal(sha256Hex(readFileSync(destPath)), betaCheck.artifact.sha256)
      return `beta=${v1} verified & range-downloaded (${String(rangeRequestsServed - rangeBefore)} 206 chunks); stable remained ${v0}`
    })

    // 2. Deterministic canary rollout (10 -> 30 -> 100) and monotonic rejection (30 -> 10).
    await runScenario('stable-canary-rollout-monotonic', async () => {
      serveManifest('stable', v1Stable10Signed.raw, v1Stable10Signed.sigRaw)
      const { enrolledId, deferredId } = findIdsForBucket(v1StableRollout10.rollout.salt, bucket => bucket < 10)

      const enrolled = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        installationId: enrolledId,
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(enrolled.status, 'update-available')

      const deferred = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        installationId: deferredId,
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(deferred.status, 'up-to-date')
      assert.equal(deferred.deferredByRollout, true)

      const manualBypass = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        installationId: deferredId,
        manual: true,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(manualBypass.status, 'update-available')

      const live10 = { source: 'v2', version: v1, channel: 'stable', manifest: v1StableRollout10 }
      const step30 = assertMonotonicRollout({
        candidateVersion: v1,
        candidateRollout: 30,
        candidateArtifacts: v1StableRollout10.artifacts,
        liveManifest: live10,
      })
      assert.equal(step30.beforePercentage, 10)
      assert.equal(step30.afterPercentage, 30)

      const live30 = {
        source: 'v2',
        version: v1,
        channel: 'stable',
        manifest: { ...v1StableRollout10, rollout: { ...v1StableRollout10.rollout, percentage: 30 } },
      }
      assert.throws(
        () => assertMonotonicRollout({ candidateVersion: v1, candidateRollout: 10, liveManifest: live30 }),
        /cannot decrease/,
      )
      assertMonotonicRollout({ candidateVersion: v1, candidateRollout: 100, liveManifest: live30 })

      serveManifest('stable', v1Stable100Signed.raw, v1Stable100Signed.sigRaw)
      const nowEnrolled = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        installationId: deferredId,
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(nowEnrolled.status, 'update-available')
      return `rollout 10->30->100 verified; 30->10 rejected`
    })

    // 3. Tampered manifest signature is rejected by the real updater.
    await runScenario('tampered-manifest-signature-rejected', async () => {
      const tamperedRaw = Buffer.from(v1Stable100Signed.raw)
      const needle = '"percentage": 100'
      const idx = tamperedRaw.indexOf(needle)
      assert.ok(idx >= 0, 'expected percentage field in manifest')
      tamperedRaw[idx + needle.length - 1] = '1'.charCodeAt(0)
      serveManifest('stable', tamperedRaw, v1Stable100Signed.sigRaw)

      await assert.rejects(
        checkOmniMuxManifest({
          currentVersion: v0,
          channel: 'stable',
          platform: 'darwin',
          arch: 'arm64',
          osVersion: '15.0',
          manual: true,
          request: loopbackFetch,
          publicKeys,
          requireSignature: true,
        }),
        error => error?.code === 'SIGNATURE_INVALID',
      )
      return 'tampered manifest rejected with SIGNATURE_INVALID'
    })

    // 4. Tampered artifact bytes are rejected by the real downloader.
    await runScenario('tampered-artifact-checksum-rejected', async () => {
      serveManifest('stable', v1Stable100Signed.raw, v1Stable100Signed.sigRaw)
      const path = `/releases/v${v1}/${stagedV1.names.arm64}`
      tamperArtifactPath = path
      try {
        const destPath = join(downloadsDir, `tampered-${stagedV1.names.arm64}`)
        await assert.rejects(
          downloadOmniMuxArtifact({
            url: `${DRILL_ORIGIN}${path}`,
            platform: 'darwin',
            destinationPath: destPath,
            expectedSha256: sha256Hex(stagedV1.buffers.arm64),
            expectedSize: stagedV1.buffers.arm64.length,
            request: loopbackArtifactFetch,
          }),
          error => error?.code === 'CHECKSUM_MISMATCH',
        )
      } finally {
        tamperArtifactPath = null
      }
      return 'tampered installer rejected with CHECKSUM_MISMATCH'
    })

    // 5. Mandatory version floor and critical urgency bypass 0% rollout deferral.
    await runScenario('mandatory-floor-and-critical-urgency', async () => {
      const floorManifest = buildManifestV2(stagedV1.versionDir, {
        version: v1,
        channel: 'stable',
        baseUrl: DRILL_ORIGIN,
        rolloutPercentage: 0,
        minSupportedVersion: v1,
        urgency: 'normal',
        publishedAt: '2026-12-29T02:00:00.000Z',
      }).manifestV2
      const floorSigned = signJson(floorManifest, keys.privateKeyBase64)
      serveManifest('stable', floorSigned.raw, floorSigned.sigRaw)
      const floorCheck = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'win32',
        osVersion: '10.0.22621',
        installationId: '00000000-0000-4000-8000-000000000001',
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(floorCheck.status, 'update-available')
      assert.equal(floorCheck.mandatory, true)

      const criticalManifest = buildManifestV2(stagedV1.versionDir, {
        version: v1,
        channel: 'stable',
        baseUrl: DRILL_ORIGIN,
        rolloutPercentage: 0,
        urgency: 'critical',
        publishedAt: '2026-12-29T03:00:00.000Z',
      }).manifestV2
      const criticalSigned = signJson(criticalManifest, keys.privateKeyBase64)
      serveManifest('stable', criticalSigned.raw, criticalSigned.sigRaw)
      const criticalCheck = await checkOmniMuxManifest({
        currentVersion: v0,
        channel: 'stable',
        platform: 'darwin',
        arch: 'x64',
        osVersion: '14.5',
        installationId: '00000000-0000-4000-8000-000000000001',
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(criticalCheck.status, 'update-available')
      assert.equal(criticalCheck.mandatory, true)
      return 'floor and critical urgency both bypass 0% rollout deferral'
    })

    // 6. Emergency stop-bleed rollback blocks un-updated clients without downgrading updated clients.
    await runScenario('stop-bleed-feed-rollback', async () => {
      const liveV1 = { source: 'v2', version: v1, channel: 'stable', manifest: v1StableRollout100 }
      assert.throws(
        () => assertStopBleedRollback({ targetVersion: v0, expectedLiveVersion: v1, liveManifest: liveV1, reason: 'bad' }),
        /explicit --reason/,
      )
      assert.throws(
        () => assertStopBleedRollback({ targetVersion: v0, expectedLiveVersion: v2, liveManifest: liveV1, reason: 'critical regression in candidate' }),
        /live version mismatch/,
      )
      assertStopBleedRollback({
        targetVersion: v0,
        expectedLiveVersion: v1,
        liveManifest: liveV1,
        reason: 'critical startup crash regression in candidate',
      })

      serveManifest('stable', v0StableSigned.raw, v0StableSigned.sigRaw)
      const oldClient = await checkOmniMuxManifest({
        currentVersion: vOld,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        manual: false,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(oldClient.status, 'update-available')
      assert.equal(oldClient.latestVersion, v0)

      const updatedClient = await checkOmniMuxManifest({
        currentVersion: v1,
        channel: 'stable',
        platform: 'darwin',
        arch: 'arm64',
        osVersion: '15.0',
        manual: true,
        request: loopbackFetch,
        publicKeys,
        requireSignature: true,
      })
      assert.equal(updatedClient.status, 'up-to-date')
      return `stopped bleed at ${v0}; ${v1} client not downgraded`
    })

    // 7. Forward fix supersedes rolled-back version for every client.
    await runScenario('forward-fix-supersedes-rollback', async () => {
      serveManifest('stable', v2StableSigned.raw, v2StableSigned.sigRaw)
      for (const clientVer of [v0, v1]) {
        const res = await checkOmniMuxManifest({
          currentVersion: clientVer,
          channel: 'stable',
          platform: 'darwin',
          arch: 'arm64',
          osVersion: '15.0',
          manual: false,
          request: loopbackFetch,
          publicKeys,
          requireSignature: true,
        })
        assert.equal(res.status, 'update-available')
        assert.equal(res.latestVersion, v2)
      }
      return `both ${v0} and ${v1} advance cleanly to ${v2}`
    })
  } finally {
    if (server) {
      server.closeAllConnections?.()
      await new Promise(resolveClose => server.close(resolveClose))
    }
    rmSync(workRoot, { recursive: true, force: true })
  }

  const passedCount = scenarios.filter(item => item.ok).length
  const failedCount = scenarios.length - passedCount
  return {
    ok: failedCount === 0,
    version: v1,
    candidateMode: useRealDir ? 'real-artifacts' : 'synthetic',
    versionsExercised: { vOld, v0, v1, v2 },
    durationMs: Date.now() - startedAt,
    passedCount,
    failedCount,
    scenarios,
  }
}

function parseCliArgs(argv) {
  let dir
  let version
  let json = false
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      json = true
    } else if (arg === '--dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('--dir requires a directory path')
      dir = next
      i += 1
    } else if (arg === '--version') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) throw new Error('--version requires a SemVer value')
      version = next
      i += 1
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return { dir, version, json }
}

async function main() {
  let options
  try {
    options = parseCliArgs(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`release-loopback-drill: ${error.message}\n`)
    process.exitCode = 2
    return
  }
  const report = await runReleaseLoopbackDrill(options)
  if (options.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    for (const s of report.scenarios) {
      const mark = s.ok ? 'PASS' : 'FAIL'
      console.log(`${mark} ${s.id} (${String(s.durationMs)}ms) ${s.ok ? s.detail : s.error}`)
    }
    console.log(`\nrelease-loopback-drill: ${String(report.passedCount)}/${String(report.scenarios.length)} passed (${String(report.durationMs)}ms)`)
  }
  if (!report.ok) process.exitCode = 1
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  main().catch(error => {
    console.error(`release-loopback-drill: ${error.message}`)
    process.exitCode = 1
  })
}
