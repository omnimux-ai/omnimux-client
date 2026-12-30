import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { planCloudR2Publish } from './r2-publish-plan.mjs'

const script = fileURLToPath(new URL('./r2-publish-plan.mjs', import.meta.url))

test('defaults beta publish to 100% without market sync and stable publish to 10% with market sync', () => {
  const beta = planCloudR2Publish({ mode: 'publish', channel: 'beta', version: 'v2.0.44' })
  assert.equal(beta.version, '2.0.44')
  assert.equal(beta.rollout_percentage, '100')
  assert.equal(beta.sync_market, false)
  assert.equal(beta.needs_release_download, true)
  assert.equal(beta.needs_purge, true)

  const betaCanary = planCloudR2Publish({ mode: 'publish', channel: 'beta', version: '2.0.44', rolloutPercentage: '10' })
  assert.equal(betaCanary.rollout_percentage, '10')
  assert.equal(betaCanary.sync_market, false)

  const stable = planCloudR2Publish({ mode: 'publish', channel: 'stable', version: '2.0.44' })
  assert.equal(stable.rollout_percentage, '10')
  assert.equal(stable.sync_market, true)
  assert.equal(stable.needs_purge, true)
})

test('handles partial, rollout, and stop-bleed modes with exact flags and guards', () => {
  const partial = planCloudR2Publish({
    mode: 'partial',
    channel: 'beta',
    version: '2.0.45',
    rolloutPercentage: '50',
  })
  assert.equal(partial.rollout_percentage, '')
  assert.equal(partial.sync_market, false)
  assert.equal(partial.needs_release_download, true)
  assert.equal(partial.needs_purge, false)

  const rollout = planCloudR2Publish({
    mode: 'rollout',
    channel: 'stable',
    version: '2.0.45',
    rolloutPercentage: '30',
    minSupportedVersion: 'v2.0.40',
    urgency: 'critical',
    dryRun: true,
  })
  assert.equal(rollout.rollout_percentage, '30')
  assert.equal(rollout.min_supported_version, '2.0.40')
  assert.equal(rollout.urgency, 'critical')
  assert.equal(rollout.sync_market, false)
  assert.equal(rollout.needs_release_download, false)
  assert.equal(rollout.needs_purge, false)

  const stopBleed = planCloudR2Publish({
    mode: 'stop-bleed',
    channel: 'stable',
    version: '2.0.44',
    expectedLiveVersion: 'v2.0.45',
    reason: 'critical startup crash regression in 2.0.45',
  })
  assert.equal(stopBleed.expected_live_version, '2.0.45')
  assert.equal(stopBleed.sync_market, false)
  assert.equal(stopBleed.needs_release_download, false)
  assert.equal(stopBleed.needs_purge, true)
})

test('rejects invalid combinations, dry_run on publish/partial, and mismatched release refs', () => {
  assert.throws(() => planCloudR2Publish({ mode: 'bogus', channel: 'beta', version: '2.0.44' }), /invalid mode/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'nightly', version: '2.0.44' }), /invalid channel/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'stable', version: '2.0.44-beta.1' }), /cannot be promoted to stable/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'beta', version: '2.0.44', dryRun: true }), /dry_run is supported only/)
  assert.throws(() => planCloudR2Publish({ mode: 'partial', channel: 'beta', version: '2.0.44', dryRun: true }), /dry_run is supported only/)
  assert.throws(() => planCloudR2Publish({ mode: 'rollout', channel: 'beta', version: '2.0.44' }), /rollout_percentage is required/)
  assert.throws(() => planCloudR2Publish({ mode: 'rollout', channel: 'beta', version: '2.0.44', rolloutPercentage: '01' }), /rollout/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'beta', version: '2.0.44', minSupportedVersion: '2.0.45' }), /cannot be newer/)
  assert.throws(() => planCloudR2Publish({ mode: 'stop-bleed', channel: 'stable', version: '2.0.45', expectedLiveVersion: '2.0.45', reason: 'critical regression found' }), /strictly older/)
  assert.throws(() => planCloudR2Publish({ mode: 'stop-bleed', channel: 'stable', version: '2.0.44', expectedLiveVersion: '2.0.45', reason: 'too short' }), /explicit reason/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'beta', version: '2.0.44', targetRef: 'refs/heads/feature/x' }), /main or release\/v/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'beta', version: '2.0.45', targetRef: 'refs/heads/release/v2.0.44', pkgVersion: '2.0.44' }), /does not match requested version/)
  assert.throws(() => planCloudR2Publish({ mode: 'publish', channel: 'beta', version: '2.0.44', targetRef: 'refs/heads/release/v2.0.44', pkgVersion: '2.0.43' }), /package\.json version/)
  assert.throws(() => planCloudR2Publish({ mode: 'stop-bleed', channel: 'stable', version: '2.0.44', expectedLiveVersion: '2.0.46', reason: 'critical regression found', targetRef: 'refs/heads/release/v2.0.45', pkgVersion: '2.0.45' }), /must match expected_live_version/)
  const okBranchStop = planCloudR2Publish({ mode: 'stop-bleed', channel: 'stable', version: '2.0.44', expectedLiveVersion: '2.0.45', reason: 'critical regression found', targetRef: 'refs/heads/release/v2.0.45', pkgVersion: '2.0.45' })
  assert.equal(okBranchStop.expected_live_version, '2.0.45')
})

test('CLI emits structured JSON and writes GITHUB_OUTPUT safely', () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-r2-plan-'))
  const outputFile = join(dir, 'github-output.txt')
  try {
    const res = spawnSync(process.execPath, [script], {
      env: Object.assign({}, process.env, {
        INPUT_MODE: 'stop-bleed',
        INPUT_CHANNEL: 'beta',
        INPUT_VERSION: '2.0.44',
        INPUT_EXPECTED_LIVE_VERSION: '2.0.45',
        INPUT_REASON: 'critical startup crash\nline two check',
        INPUT_DRY_RUN: 'true',
        TARGET_REF: 'refs/heads/main',
        GITHUB_OUTPUT: outputFile,
      }),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    const json = JSON.parse(res.stdout)
    assert.equal(json.dry_run, true)
    assert.equal(json.needs_purge, false)
    const out = readFileSync(outputFile, 'utf8')
    assert.match(out, /mode=stop-bleed/)
    assert.match(out, /channel=beta/)
    assert.match(out, /reason<<EOF_[0-9a-f]+\ncritical startup crash\nline two check\nEOF_[0-9a-f]+/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
