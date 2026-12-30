import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  const trailer = Buffer.alloc(512, 0)
  trailer.write('koly', 0, 'ascii')
  const dmg = Buffer.concat([Buffer.from(`dmg-${version}-${marker}`), trailer])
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
