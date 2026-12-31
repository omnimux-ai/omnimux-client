import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  captureLiveChannelSnapshot,
  executePlan,
  getStatus,
  planPromote,
  planRollout,
  planStopBleed,
  qualifyCandidate,
  registerCandidate,
  runPreflight,
} from './release-ctl.mjs'
import { generateEd25519KeyPair, signManifestBytes } from './sign-release-manifest.mjs'

const script = fileURLToPath(new URL('./release-ctl.mjs', import.meta.url))
const tempRoots = []

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

function makeArtifacts(version, marker = 'v1') {
  const dir = makeTmp(`omnimux-ctl-artifacts-${version}-`)
  const payload = Buffer.alloc(2560, 0x41)
  payload.write(`dmg-${version}-${marker}`, 0, 'utf8')
  const trailer = Buffer.alloc(512, 0)
  trailer.write('koly', 0, 'ascii')
  const dmg = Buffer.concat([payload, trailer])
  const exe = Buffer.alloc(128, 0)
  exe.write('MZ', 0, 'ascii')
  exe.writeUInt32LE(0x40, 0x3c)
  Buffer.from([0x50, 0x45, 0x00, 0x00]).copy(exe, 0x40)
  Buffer.from(`exe-${version}-${marker}`).copy(exe, 0x44)
  writeFileSync(join(dir, `OmniMux-${version}-arm64.dmg`), dmg)
  writeFileSync(join(dir, `OmniMux-${version}-x64.dmg`), dmg)
  writeFileSync(join(dir, `OmniMux-${version}-x64-Setup.exe`), exe)
  return dir
}

test('status and preflight report coherent workspace and fail on invalid channel/version', () => {
  const ledgerDir = makeTmp('omnimux-ctl-ledger-')
  const status = getStatus({ ledgerDir })
  assert.equal(status.ok, true)
  assert.equal(status.versions.versionsMatch, true)
  assert.ok(status.nextLegalActions.length > 0)

  const preflightOk = runPreflight({ version: '2.0.45', channel: 'beta' })
  assert.equal(preflightOk.ok, true, JSON.stringify(preflightOk.checks.filter(c => !c.ok)))
  assert.equal(preflightOk.checks.length, 6)

  const preflightBad = runPreflight({ version: '2.0.45-beta.1', channel: 'stable' })
  assert.equal(preflightBad.ok, false)
  assert.equal(preflightBad.checks.find(c => c.id === 'channel-version')?.ok, false)
})

test('candidate ledger enforces immutability, qualification, beta-before-stable, approvalHash, rollout, and stop-bleed', async () => {
  const ledgerDir = makeTmp('omnimux-ctl-flow-')
  const artifactsDir = makeArtifacts('2.0.45', 'build-a')
  const tamperedArtifactsDir = makeArtifacts('2.0.45', 'build-b')
  const keys = generateEd25519KeyPair()

  // 1. Register candidate & verify idempotency and immutability conflict.
  const reg1 = registerCandidate({ version: '2.0.45', dir: artifactsDir, ledgerDir })
  assert.equal(reg1.ok, true)
  assert.equal(reg1.idempotent, false)
  const reg2 = registerCandidate({ version: '2.0.45', dir: artifactsDir, ledgerDir })
  assert.equal(reg2.idempotent, true)
  assert.throws(
    () => registerCandidate({ version: '2.0.45', dir: tamperedArtifactsDir, ledgerDir }),
    /immutable candidate conflict/,
  )

  // 2. Refuse promotion before qualification.
  await assert.rejects(
    () => planPromote({ version: '2.0.45', channel: 'beta', offline: true, ledgerDir }),
    /not qualified/,
  )

  // 3. Qualify candidate against real artifacts via zero-sudo loopback drill.
  const qual = await qualifyCandidate({ version: '2.0.45', ledgerDir })
  assert.equal(qual.ok, true, JSON.stringify(qual.qualification))
  assert.equal(qual.qualification.drill.candidateMode, 'real-artifacts')
  assert.equal(qual.qualification.drill.passedCount, 7)

  // 4. Plan beta promotion (default rollout 100%) and verify execute-plan approvalHash guard.
  const betaPlanRes = await planPromote({
    version: '2.0.45',
    channel: 'beta',
    offline: true,
    signingPrivateKey: keys.privateKeyBase64,
    keyId: 'k1',
    requireSignature: true,
    ledgerDir,
  })
  assert.equal(betaPlanRes.ok, true)
  assert.equal(betaPlanRes.plan.rolloutPercentage, 100)
  assert.equal(betaPlanRes.plan.signed, true)
  assert.equal(existsSync(betaPlanRes.plan.stagedFiles.sig), true)

  await assert.rejects(
    () => executePlan({ planPath: betaPlanRes.planPath, confirmHumanApproval: 'wronghash', dryRun: true, ledgerDir }),
    /approvalHash mismatch/,
  )
  const dryBeta = await executePlan({
    planPath: betaPlanRes.planPath,
    confirmHumanApproval: betaPlanRes.plan.approvalHash,
    dryRun: true,
    ledgerDir,
  })
  assert.equal(dryBeta.ok, true)
  assert.equal(dryBeta.dryRun, true)

  // 5. Stable promotion without beta record requires explicit bypass reason, and defaults to 10% canary.
  await assert.rejects(
    () => planPromote({ version: '2.0.45', channel: 'stable', offline: true, ledgerDir }),
    /prior beta promotion/,
  )
  const stablePlanRes = await planPromote({
    version: '2.0.45',
    channel: 'stable',
    offline: true,
    allowDirectStableReason: 'local rehearsal verifying 10 percent canary default',
    signingPrivateKey: keys.privateKeyBase64,
    ledgerDir,
  })
  assert.equal(stablePlanRes.plan.rolloutPercentage, 10)

  // 6. Rollout enforces monotonic 10 -> 30 and rejects 10 -> 5 or artifact drift.
  const liveFile = join(makeTmp('omnimux-live-'), 'stable.json')
  const liveV2 = JSON.parse(readFileSync(stablePlanRes.plan.stagedFiles.v2, 'utf8'))
  writeFileSync(liveFile, JSON.stringify(liveV2, null, 2))

  const rolloutUp = await planRollout({
    version: '2.0.45',
    channel: 'stable',
    rolloutPercentage: 30,
    liveManifestFile: liveFile,
    signingPrivateKey: keys.privateKeyBase64,
    ledgerDir,
  })
  assert.equal(rolloutUp.plan.beforePercentage, 10)
  assert.equal(rolloutUp.plan.afterPercentage, 30)

  await assert.rejects(
    () => planRollout({
      version: '2.0.45',
      channel: 'stable',
      rolloutPercentage: 5,
      liveManifestFile: liveFile,
      ledgerDir,
    }),
    /cannot decrease/,
  )

  // 7. Stop-bleed validates snapshot signature, expected live version, and explicit reason.
  const snapDir = makeTmp('omnimux-snap-2.0.44-')
  const snapV2Dir = join(snapDir, 'api', 'desktop', 'v2')
  mkdirSync(snapV2Dir, { recursive: true })
  const oldManifest = `${JSON.stringify({
    ...liveV2,
    version: '2.0.44',
    rollout: { percentage: 100, salt: '2.0.44-stable' },
    artifacts: Object.fromEntries(
      Object.entries(liveV2.artifacts).map(([platform, entry]) => [
        platform,
        {
          ...entry,
          url: entry.url.replaceAll('/releases/v2.0.45/', '/releases/v2.0.44/').replaceAll('2.0.45', '2.0.44'),
        },
      ]),
    ),
  }, null, 2)}\n`
  writeFileSync(join(snapV2Dir, 'stable.json'), oldManifest)
  writeFileSync(
    join(snapV2Dir, 'stable.json.sig'),
    JSON.stringify(signManifestBytes(Buffer.from(oldManifest, 'utf8'), { privateKey: keys.privateKeyBase64, keyId: 'k1' })),
  )
  const rollback = await planStopBleed({
    channel: 'stable',
    expectedLiveVersion: '2.0.45',
    targetVersion: '2.0.44',
    snapshotDir: snapDir,
    reason: 'critical startup crash regression in 2.0.45',
    liveManifestFile: liveFile,
    offline: true,
    publicKey: keys.publicKeyBase64,
    requireSignature: true,
    ledgerDir,
  })
  assert.equal(rollback.ok, true)
  assert.equal(rollback.plan.signatureVerified, true)
  assert.match(rollback.plan.warningZh, /不会自动降级/)

  await assert.rejects(
    () => planStopBleed({
      channel: 'stable',
      expectedLiveVersion: '2.0.45',
      targetVersion: '2.0.45',
      snapshotDir: snapDir,
      reason: 'critical startup crash regression in 2.0.45',
      liveManifestFile: liveFile,
      offline: true,
      ledgerDir,
    }),
    /strictly older/,
  )

  // 8. Audit log records events without leaking secrets.
  const auditText = readFileSync(join(ledgerDir, 'audit', 'events.jsonl'), 'utf8')
  assert.match(auditText, /candidate-registered/)
  assert.match(auditText, /candidate-qualified/)
  assert.match(auditText, /plan-created/)
  assert.match(auditText, /plan-executed/)
  assert.equal(auditText.includes(keys.privateKeyBase64), false)
})

test('CLI status --json works and unknown command exits 2', () => {
  const ledgerDir = makeTmp('omnimux-ctl-cli-')
  const ok = spawnSync(process.execPath, [script, 'status', '--ledger-dir', ledgerDir, '--json'], { encoding: 'utf8' })
  assert.equal(ok.status, 0, ok.stderr)
  const parsed = JSON.parse(ok.stdout)
  assert.equal(parsed.ok, true)
  const bad = spawnSync(process.execPath, [script, 'nope'], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
})

test('planPromote captures raw signed snapshot for stop-bleed, parses Markdown notes, cleans stale .sig, and executePlan guards TOCTOU + forwards flags', async () => {
  const ledgerDir = makeTmp('omnimux-ctl-reg-')
  const artifactsDir = makeArtifacts('2.0.45', 'reg-build')
  const keys = generateEd25519KeyPair()

  registerCandidate({ version: '2.0.45', dir: artifactsDir, ledgerDir })
  const qual = await qualifyCandidate({ version: '2.0.45', ledgerDir })
  assert.equal(qual.ok, true, JSON.stringify(qual.qualification))

  // Missing --notes-file must fail loudly rather than dropping notes silently.
  await assert.rejects(
    () => planPromote({
      version: '2.0.45',
      channel: 'beta',
      offline: true,
      notesFile: join(ledgerDir, 'does-not-exist.md'),
      ledgerDir,
    }),
    /--notes-file does not exist/,
  )

  // Markdown --notes-file works identically to build-release-metadata.mjs.
  const notesPath = join(makeTmp('omnimux-notes-'), 'notes.md')
  writeFileSync(notesPath, '## 更新亮点\n- 修复测试发布控制面\n## Highlights\n- Fix release control plane\n')

  // First plan signed, then re-plan unsigned -> stale .sig must be deleted.
  const signedBeta = await planPromote({
    version: '2.0.45',
    channel: 'beta',
    offline: true,
    notesFile: notesPath,
    signingPrivateKey: keys.privateKeyBase64,
    keyId: 'k2',
    requireSignature: true,
    ledgerDir,
  })
  assert.equal(existsSync(signedBeta.plan.stagedFiles.sig), true)
  const stagedBetaV2 = JSON.parse(readFileSync(signedBeta.plan.stagedFiles.v2, 'utf8'))
  assert.deepEqual(stagedBetaV2.notes, {
    zh: ['修复测试发布控制面'],
    en: ['Fix release control plane'],
  })

  const dryPromote = await executePlan({
    planPath: signedBeta.planPath,
    confirmHumanApproval: signedBeta.plan.approvalHash,
    dryRun: true,
    ledgerDir,
  })
  assert.equal(dryPromote.ok, true)
  assert.match(dryPromote.wouldRun, /--metadata-dir/)

  const unsignedBeta = await planPromote({
    version: '2.0.45',
    channel: 'beta',
    offline: true,
    ledgerDir,
  })
  assert.equal(unsignedBeta.plan.signed, false)
  assert.equal(existsSync(`${unsignedBeta.plan.stagedFiles.v2}.sig`), false)

  // Loopback server serving a live signed 2.0.44 stable feed for raw snapshot capture.
  let baseUrl = ''
  const makeLiveV2Raw = (origin, ver = '2.0.44', pct = 100) => `${JSON.stringify({
    schemaVersion: 2,
    product: 'omnimux',
    channel: 'stable',
    version: ver,
    publishedAt: '2026-12-28T00:00:00.000Z',
    urgency: 'normal',
    rollout: { percentage: pct, salt: `${ver}-stable` },
    releaseNotesUrl: `https://github.com/omnimux-ai/omnimux-client/releases/tag/v${ver}`,
    notes: { zh: [], en: [] },
    artifacts: {
      'darwin-arm64': { url: `${origin}/releases/v${ver}/OmniMux-${ver}-arm64.dmg`, sha256: 'a'.repeat(64), size: 10 },
      'darwin-x64': { url: `${origin}/releases/v${ver}/OmniMux-${ver}-x64.dmg`, sha256: 'a'.repeat(64), size: 10 },
      'win32-x64': { url: `${origin}/releases/v${ver}/OmniMux-${ver}-x64-Setup.exe`, sha256: 'a'.repeat(64), size: 10 },
    },
  }, null, 2)}\n`

  let liveVersion = '2.0.44'
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const rawV2 = makeLiveV2Raw(baseUrl, liveVersion, liveVersion === '2.0.45' ? 10 : 100)
    const sigRaw = `${JSON.stringify(signManifestBytes(Buffer.from(rawV2, 'utf8'), { privateKey: keys.privateKeyBase64, keyId: 'k1' }), null, 2)}\n`
    if (url.pathname === '/api/desktop/v2/stable.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(rawV2)
      return
    }
    if (url.pathname === '/api/desktop/v2/stable.json.sig') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(sigRaw)
      return
    }
    if (url.pathname === '/api/desktop/version-stable.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ version: liveVersion, channel: 'stable', sha256: { macArm64: 'a'.repeat(64) } }))
      return
    }
    if (url.pathname.startsWith('/releases/v2.0.44/')) {
      res.writeHead(200, { 'content-length': '10' })
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${server.address().port}`
  try {
    const stablePlan = await planPromote({
      version: '2.0.45',
      channel: 'stable',
      baseUrl,
      allowDirectStableReason: 'regression test for byte-exact raw snapshot capture',
      signingPrivateKey: keys.privateKeyBase64,
      keyId: 'k2',
      requireSignature: true,
      ledgerDir,
    })
    assert.equal(stablePlan.plan.previousLiveVersion, '2.0.44')
    assert.ok(stablePlan.plan.savedSnapshotDir)

    // Auto-captured snapshot must pass stop-bleed signature verification with zero --snapshot-dir override.
    liveVersion = '2.0.45'
    const rollbackPlan = await planStopBleed({
      channel: 'stable',
      expectedLiveVersion: '2.0.45',
      targetVersion: '2.0.44',
      reason: 'critical regression caught during post-promote test',
      baseUrl,
      publicKey: keys.publicKeyBase64,
      requireSignature: true,
      ledgerDir,
    })
    assert.equal(rollbackPlan.plan.signatureVerified, true)
    const dryStop = await executePlan({
      planPath: rollbackPlan.planPath,
      confirmHumanApproval: rollbackPlan.plan.approvalHash,
      dryRun: true,
      ledgerDir,
    })
    assert.match(dryStop.wouldRun, /--require-signature/)

    // Rollout dry-run must forward --min-supported-version, --urgency, and --key-id.
    const liveV2Path = join(makeTmp('omnimux-live-fwd-'), 'stable.json')
    const stagedStableV2 = JSON.parse(readFileSync(stablePlan.plan.stagedFiles.v2, 'utf8'))
    writeFileSync(liveV2Path, `${JSON.stringify({ ...stagedStableV2, rollout: { percentage: 10, salt: '2.0.45-stable' } }, null, 2)}\n`)
    const rolloutPlan = await planRollout({
      version: '2.0.45',
      channel: 'stable',
      rolloutPercentage: 30,
      minSupportedVersion: '2.0.40',
      urgency: 'critical',
      keyId: 'k2',
      baseUrl,
      liveManifestFile: liveV2Path,
      signingPrivateKey: keys.privateKeyBase64,
      ledgerDir,
    })
    const dryRollout = await executePlan({
      planPath: rolloutPlan.planPath,
      confirmHumanApproval: rolloutPlan.plan.approvalHash,
      dryRun: true,
      ledgerDir,
    })
    assert.match(dryRollout.wouldRun, /--min-supported-version 2\.0\.40/)
    assert.match(dryRollout.wouldRun, /--urgency critical/)
    assert.match(dryRollout.wouldRun, /--key-id k2/)
    assert.match(dryRollout.wouldRun, /--require-signature/)

    // TOCTOU tamper detection: modifying an artifact after register must fail executePlan.
    writeFileSync(join(artifactsDir, 'OmniMux-2.0.45-arm64.dmg'), Buffer.from('tampered-after-register'))
    await assert.rejects(
      () => executePlan({
        planPath: stablePlan.planPath,
        confirmHumanApproval: stablePlan.plan.approvalHash,
        dryRun: true,
        ledgerDir,
      }),
      /modified on disk/,
    )
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

async function createCtlMockCloudflareServer({
  accountId = 'test-account-id',
  bucketName = 'omnimux-dist-test',
  zoneId = 'test-zone-id',
} = {}) {
  const objects = new Map()
  const uploadLog = []
  const purgeLog = []
  let failPutOnceKey = null
  let failPurgeStatus = 0
  const listPrefix = `/client/v4/accounts/${accountId}/r2/buckets/${bucketName}/objects`
  const purgePath = `/client/v4/zones/${zoneId}/purge_cache`

  const readBody = req => new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', chunk => { chunks.push(chunk) })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (req.method === 'GET' && url.pathname === listPrefix) {
        const result = []
        for (const [key, entry] of objects.entries()) {
          result.push({ key, size: entry.body.length, uploaded: '2026-12-30T00:00:00.000Z' })
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, result }))
        return
      }
      if (req.method === 'PUT' && url.pathname.startsWith(`${listPrefix}/`)) {
        const key = decodeURIComponent(url.pathname.slice(listPrefix.length + 1))
        const body = await readBody(req)
        if (failPutOnceKey === key) {
          failPutOnceKey = null
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ success: false, errors: [{ code: 500, message: 'mock put error' }] }))
          return
        }
        const contentType = String(req.headers['content-type'] || 'application/octet-stream')
        objects.set(key, { body, contentType })
        uploadLog.push({ key, size: body.length })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, result: { etag: 'mock-etag' } }))
        return
      }
      if (req.method === 'POST' && url.pathname === purgePath) {
        const raw = await readBody(req)
        const parsed = JSON.parse(raw.toString('utf8'))
        if (failPurgeStatus > 0) {
          res.writeHead(failPurgeStatus, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ success: false, errors: [{ code: failPurgeStatus, message: 'mock purge error' }] }))
          return
        }
        purgeLog.push(Array.isArray(parsed.files) ? parsed.files : [])
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ success: true, result: { id: 'purge-ok' } }))
        return
      }
      const cdnKey = url.pathname.slice(1)
      if ((req.method === 'GET' || req.method === 'HEAD') && objects.has(cdnKey)) {
        const entry = objects.get(cdnKey)
        res.writeHead(200, { 'content-type': entry.contentType, 'content-length': String(entry.body.length) })
        res.end(req.method === 'HEAD' ? undefined : entry.body)
        return
      }
      res.writeHead(404)
      res.end('not found')
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end(error instanceof Error ? error.message : String(error))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${String(port)}`
  return {
    baseUrl,
    apiBaseUrl: `${baseUrl}/client/v4`,
    objects,
    uploadLog,
    purgeLog,
    setFailPutOnceKey: key => { failPutOnceKey = key },
    setFailPurgeStatus: status => { failPurgeStatus = status },
    close: async () => {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    },
  }
}

test('captureLiveChannelSnapshot clears stale .sig on 404 and rejects concurrent version drift', async () => {
  const ledgerDir = makeTmp('omnimux-ctl-snap-')
  const snapDir = join(ledgerDir, 'channels', 'stable', 'snapshots', '2.0.44')
  const staleV2Path = join(snapDir, 'api', 'desktop', 'v2', 'stable.json')
  const staleSigPath = `${staleV2Path}.sig`
  mkdirSync(join(snapDir, 'api', 'desktop', 'v2'), { recursive: true })
  writeFileSync(staleV2Path, '{"old":true}\n')
  writeFileSync(staleSigPath, '{"stale":true}\n')

  const validV2 = JSON.stringify({
    schemaVersion: 2,
    product: 'omnimux',
    channel: 'stable',
    version: '2.0.44',
    rollout: { percentage: 100, salt: '2.0.44-stable' },
    artifacts: {},
  })
  const mockNoSig = async url => {
    const parsed = new URL(url)
    if (parsed.pathname === '/api/desktop/v2/stable.json') {
      return new Response(validV2, { status: 200 })
    }
    return new Response('missing', { status: 404 })
  }
  const writtenDir = await captureLiveChannelSnapshot({
    ledgerDir,
    channel: 'stable',
    baseUrl: 'https://dl.omnimux.ai',
    liveManifest: { version: '2.0.44', channel: 'stable' },
    fetchImpl: mockNoSig,
  })
  assert.equal(writtenDir, snapDir)
  assert.equal(existsSync(staleSigPath), false)
  assert.equal(readFileSync(staleV2Path, 'utf8'), validV2)

  const driftedV2 = JSON.stringify({
    schemaVersion: 2,
    product: 'omnimux',
    channel: 'stable',
    version: '2.0.46',
    rollout: { percentage: 100, salt: '2.0.46-stable' },
    artifacts: {},
  })
  const mockDrift = async url => {
    const parsed = new URL(url)
    if (parsed.pathname === '/api/desktop/v2/stable.json') {
      return new Response(driftedV2, { status: 200 })
    }
    return new Response('missing', { status: 404 })
  }
  await assert.rejects(
    () => captureLiveChannelSnapshot({
      ledgerDir,
      channel: 'stable',
      baseUrl: 'https://dl.omnimux.ai',
      liveManifest: { version: '2.0.44', channel: 'stable' },
      fetchImpl: mockDrift,
    }),
    /snapshot version drift/,
  )
  // Valid snapshot written earlier must stay intact when concurrent drift throws.
  assert.equal(readFileSync(staleV2Path, 'utf8'), validV2)

  const driftedV1 = JSON.stringify({ version: '2.0.44', channel: 'beta', sha256: {} })
  const mockV1ChannelDrift = async url => {
    const parsed = new URL(url)
    if (parsed.pathname === '/api/desktop/v2/stable.json') {
      return new Response(validV2, { status: 200 })
    }
    if (parsed.pathname === '/api/desktop/version-stable.json') {
      return new Response(driftedV1, { status: 200 })
    }
    return new Response('missing', { status: 404 })
  }
  await assert.rejects(
    () => captureLiveChannelSnapshot({
      ledgerDir,
      channel: 'stable',
      baseUrl: 'https://dl.omnimux.ai',
      liveManifest: { version: '2.0.44', channel: 'stable' },
      fetchImpl: mockV1ChannelDrift,
    }),
    /snapshot v1 version\/channel drift/,
  )
  assert.equal(readFileSync(staleV2Path, 'utf8'), validV2)
})

test('executePlan rejects unsigned promote plans with leftover .sig files', async () => {
  const ledgerDir = makeTmp('omnimux-ctl-leftover-sig-')
  const artifactsDir = makeArtifacts('2.0.45', 'unsigned-build')
  registerCandidate({ version: '2.0.45', dir: artifactsDir, ledgerDir })
  const qual = await qualifyCandidate({ version: '2.0.45', ledgerDir })
  assert.equal(qual.ok, true)

  const unsignedPlan = await planPromote({
    version: '2.0.45',
    channel: 'beta',
    offline: true,
    ledgerDir,
  })
  assert.equal(unsignedPlan.plan.signed, false)
  const leftoverSig = `${unsignedPlan.plan.stagedFiles.v2}.sig`
  writeFileSync(leftoverSig, '{"leftover":true}\n')

  await assert.rejects(
    () => executePlan({
      planPath: unsignedPlan.planPath,
      confirmHumanApproval: unsignedPlan.plan.approvalHash,
      dryRun: true,
      ledgerDir,
    }),
    /unexpected staged signature file/,
  )
})

test('executePlan live lifecycle enforces single-use approvalHash replay protection and partial-failure semantics', async () => {
  const mock = await createCtlMockCloudflareServer()
  const ledgerDir = makeTmp('omnimux-ctl-live-')
  const artifactsDir44 = makeArtifacts('2.0.44', 'live-44')
  const artifactsDir45 = makeArtifacts('2.0.45', 'live-45')
  const keys = generateEd25519KeyPair()
  const mockEnv = {
    CLOUDFLARE_API_BASE_URL: mock.apiBaseUrl,
    CLOUDFLARE_ACCOUNT_ID: 'test-account-id',
    CLOUDFLARE_R2_BUCKET: 'omnimux-dist-test',
    CLOUDFLARE_API_TOKEN: 'test-r2-token',
    CLOUDFLARE_PURGE_TOKEN: 'test-purge-token',
    CLOUDFLARE_ZONE_ID: 'test-zone-id',
    OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY: keys.privateKeyBase64,
    OMNIMUX_UPDATE_PUBLIC_KEY: keys.publicKeyBase64,
  }

  try {
    // Seed live stable 2.0.44 signed feed + reachable artifacts so 2.0.45 captures a real rollback snapshot.
    registerCandidate({ version: '2.0.44', dir: artifactsDir44, ledgerDir })
    assert.equal((await qualifyCandidate({ version: '2.0.44', ledgerDir })).ok, true)
    const seedStable = await planPromote({
      version: '2.0.44',
      channel: 'stable',
      baseUrl: mock.baseUrl,
      rolloutPercentage: 100,
      allowDirectStableReason: 'seed initial stable baseline in mock Cloudflare test',
      signingPrivateKey: keys.privateKeyBase64,
      keyId: 'k1',
      requireSignature: true,
      ledgerDir,
    })
    assert.equal((await executePlan({
      planPath: seedStable.planPath,
      confirmHumanApproval: seedStable.plan.approvalHash,
      dryRun: false,
      ledgerDir,
      env: mockEnv,
    })).ok, true)

    // Register & qualify 2.0.45, dry-run beta first (must NOT block subsequent live run).
    registerCandidate({ version: '2.0.45', dir: artifactsDir45, ledgerDir })
    assert.equal((await qualifyCandidate({ version: '2.0.45', ledgerDir })).ok, true)
    const betaPlan = await planPromote({
      version: '2.0.45',
      channel: 'beta',
      baseUrl: mock.baseUrl,
      signingPrivateKey: keys.privateKeyBase64,
      keyId: 'k1',
      requireSignature: true,
      ledgerDir,
    })
    assert.equal((await executePlan({
      planPath: betaPlan.planPath,
      confirmHumanApproval: betaPlan.plan.approvalHash,
      dryRun: true,
      ledgerDir,
      env: mockEnv,
    })).ok, true)

    // Transient PUT failure on attempt 1 is retried in-process by r2-dist-sync and succeeds.
    mock.uploadLog.length = 0
    mock.purgeLog.length = 0
    mock.setFailPutOnceKey('api/desktop/v2/beta.json')
    const betaExec = await executePlan({
      planPath: betaPlan.planPath,
      confirmHumanApproval: betaPlan.plan.approvalHash,
      dryRun: false,
      ledgerDir,
      env: mockEnv,
    })
    assert.equal(betaExec.ok, true)
    const betaUploadedKeys = mock.uploadLog.map(item => item.key)
    assert.ok(betaUploadedKeys.indexOf('api/desktop/v2/beta.json.sig') < betaUploadedKeys.indexOf('api/desktop/v2/beta.json'))
    assert.equal(betaUploadedKeys.some(key => key.startsWith('releases/latest/')), false)
    assert.equal(mock.purgeLog.length, 1)

    // Replaying the exact same approvalHash is blocked for both dryRun and live execution without extra R2 calls.
    const uploadsBeforeReplay = mock.uploadLog.length
    await assert.rejects(
      () => executePlan({
        planPath: betaPlan.planPath,
        confirmHumanApproval: betaPlan.plan.approvalHash,
        dryRun: true,
        ledgerDir,
        env: mockEnv,
      }),
      /replay blocked/,
    )
    await assert.rejects(
      () => executePlan({
        planPath: betaPlan.planPath,
        confirmHumanApproval: betaPlan.plan.approvalHash,
        dryRun: false,
        ledgerDir,
        env: mockEnv,
      }),
      /replay blocked/,
    )
    assert.equal(mock.uploadLog.length, uploadsBeforeReplay)

    // Stable promotion succeeds WITHOUT allowDirectStableReason because live beta promotion was recorded.
    mock.uploadLog.length = 0
    mock.purgeLog.length = 0
    const stablePlan = await planPromote({
      version: '2.0.45',
      channel: 'stable',
      baseUrl: mock.baseUrl,
      signingPrivateKey: keys.privateKeyBase64,
      keyId: 'k1',
      requireSignature: true,
      ledgerDir,
    })
    // Simulate purge failure after R2 upload succeeded: marker must lock as partial-executed and surface recovery guidance.
    const expectedRecovery = 'node app/scripts/cf-purge-cache.mjs --version 2.0.45 --channel stable'
    mock.setFailPurgeStatus(500)
    await assert.rejects(
      () => executePlan({
        planPath: stablePlan.planPath,
        confirmHumanApproval: stablePlan.plan.approvalHash,
        dryRun: false,
        ledgerDir,
        env: mockEnv,
      }),
      error => /cf-purge-cache\.mjs/.test(String(error?.message))
        && String(error?.message).includes('partial-executed')
        && String(error?.message).includes(expectedRecovery),
    )
    const partialMarker = JSON.parse(readFileSync(join(ledgerDir, 'audit', 'executed', `${stablePlan.plan.approvalHash}.json`), 'utf8'))
    assert.equal(partialMarker.status, 'partial-executed')
    assert.equal(partialMarker.r2Uploaded, true)
    assert.equal(partialMarker.purgeFailed, true)
    assert.equal(partialMarker.purgePending, true)
    assert.equal(partialMarker.recoveryCommand, expectedRecovery)
    const channelState = JSON.parse(readFileSync(join(ledgerDir, 'channels', 'stable', 'state.json'), 'utf8'))
    assert.equal(channelState.activeVersion, '2.0.45')
    assert.equal(channelState.purgePending, true)
    await assert.rejects(
      () => executePlan({
        planPath: stablePlan.planPath,
        confirmHumanApproval: stablePlan.plan.approvalHash,
        dryRun: false,
        ledgerDir,
        env: mockEnv,
      }),
      error => /partial-executed/.test(String(error?.message)) && String(error?.message).includes(expectedRecovery),
    )
    mock.setFailPurgeStatus(0)

    // Live rollout (10 -> 30) and replay guard.
    mock.uploadLog.length = 0
    const rolloutPlan = await planRollout({
      version: '2.0.45',
      channel: 'stable',
      rolloutPercentage: 30,
      baseUrl: mock.baseUrl,
      signingPrivateKey: keys.privateKeyBase64,
      keyId: 'k1',
      requireSignature: true,
      ledgerDir,
    })
    assert.equal((await executePlan({
      planPath: rolloutPlan.planPath,
      confirmHumanApproval: rolloutPlan.plan.approvalHash,
      dryRun: false,
      ledgerDir,
      env: mockEnv,
    })).ok, true)
    assert.deepEqual(mock.uploadLog.map(item => item.key), [
      'api/desktop/snapshots/stable/v2.0.45/stable.json.sig',
      'api/desktop/snapshots/stable/v2.0.45/stable.json',
      'api/desktop/v2/stable.json.sig',
      'api/desktop/v2/stable.json',
    ])
    await assert.rejects(
      () => executePlan({
        planPath: rolloutPlan.planPath,
        confirmHumanApproval: rolloutPlan.plan.approvalHash,
        dryRun: false,
        ledgerDir,
        env: mockEnv,
      }),
      /replay blocked/,
    )

    // Live stop-bleed (2.0.45 -> 2.0.44) using auto-captured snapshot and replay guard.
    mock.uploadLog.length = 0
    const stopPlan = await planStopBleed({
      channel: 'stable',
      expectedLiveVersion: '2.0.45',
      targetVersion: '2.0.44',
      reason: 'critical startup crash regression in 2.0.45',
      baseUrl: mock.baseUrl,
      publicKey: keys.publicKeyBase64,
      requireSignature: true,
      ledgerDir,
    })
    assert.equal((await executePlan({
      planPath: stopPlan.planPath,
      confirmHumanApproval: stopPlan.plan.approvalHash,
      dryRun: false,
      ledgerDir,
      env: mockEnv,
    })).ok, true)
    assert.deepEqual(mock.uploadLog.map(item => item.key), [
      'api/desktop/rollout-state/stable.json',
      'api/desktop/v2/stable.json.sig',
      'api/desktop/v2/stable.json',
      'api/desktop/version-stable.json',
    ])
    const haltedState = JSON.parse(mock.objects.get('api/desktop/rollout-state/stable.json').body.toString('utf8'))
    assert.equal(haltedState.halted, true)
    assert.equal(haltedState.rolledBackFrom, '2.0.45')
    assert.equal(haltedState.rolledBackTo, '2.0.44')
    await assert.rejects(
      () => executePlan({
        planPath: stopPlan.planPath,
        confirmHumanApproval: stopPlan.plan.approvalHash,
        dryRun: false,
        ledgerDir,
        env: mockEnv,
      }),
      /replay blocked/,
    )

    // Pre-upload failure (non-loopback API URL rejected by r2-dist-sync before any upload) releases the marker for retry.
    const beta2Dir = makeArtifacts('2.0.46', 'live-46')
    registerCandidate({ version: '2.0.46', dir: beta2Dir, ledgerDir })
    assert.equal((await qualifyCandidate({ version: '2.0.46', ledgerDir })).ok, true)
    const retryPlan = await planPromote({
      version: '2.0.46',
      channel: 'beta',
      baseUrl: mock.baseUrl,
      signingPrivateKey: keys.privateKeyBase64,
      keyId: 'k1',
      requireSignature: true,
      ledgerDir,
    })
    const badEnv = Object.assign({}, mockEnv, { CLOUDFLARE_API_BASE_URL: 'https://evil.example.com/client/v4' })
    await assert.rejects(
      () => executePlan({
        planPath: retryPlan.planPath,
        confirmHumanApproval: retryPlan.plan.approvalHash,
        dryRun: false,
        ledgerDir,
        env: badEnv,
      }),
      /CLOUDFLARE_API_BASE_URL must target/,
    )
    assert.equal(existsSync(join(ledgerDir, 'audit', 'executed', `${retryPlan.plan.approvalHash}.json`)), false)
    assert.equal((await executePlan({
      planPath: retryPlan.planPath,
      confirmHumanApproval: retryPlan.plan.approvalHash,
      dryRun: false,
      ledgerDir,
      env: mockEnv,
    })).ok, true)
  } finally {
    await mock.close()
  }
})

test('executePlan reports file and line context for corrupted audit events.jsonl', async () => {
  const ledgerDir = makeTmp('omnimux-ctl-bad-audit-')
  const artifactsDir = makeArtifacts('2.0.45', 'bad-audit')
  registerCandidate({ version: '2.0.45', dir: artifactsDir, ledgerDir })
  assert.equal((await qualifyCandidate({ version: '2.0.45', ledgerDir })).ok, true)
  const planRes = await planPromote({ version: '2.0.45', channel: 'beta', offline: true, ledgerDir })
  const auditPath = join(ledgerDir, 'audit', 'events.jsonl')
  const existing = readFileSync(auditPath, 'utf8')
  const corruptedLine = existing.trimEnd().split(/\r?\n/u).length + 1
  writeFileSync(auditPath, `${existing}{not-valid-json\n`, 'utf8')
  await assert.rejects(
    () => executePlan({
      planPath: planRes.planPath,
      confirmHumanApproval: planRes.plan.approvalHash,
      dryRun: true,
      ledgerDir,
    }),
    new RegExp(`corrupted audit log entry in .*events\\.jsonl:${String(corruptedLine)}`),
  )
})
