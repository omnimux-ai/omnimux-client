import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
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
