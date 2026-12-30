import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  assertChannelVersionCompatible,
  assertMonotonicRollout,
  assertRemoteVersionAdvances,
  assertStopBleedRollback,
  assertVersionAdvances,
  channelForVersion,
  compareVersions,
  fetchLiveManifest,
  fetchLiveVersion,
  parseVersion,
} from './verify-version-advance.mjs'

const manifestResponse = (version, channel) => ({
  status: 200,
  ok: true,
  statusText: 'OK',
  json: async () => ({ version, channel, sha256: {} }),
})

test('compares stable versions numerically', () => {
  assert.ok(compareVersions('2.0.24', '2.0.23') > 0)
  assert.ok(compareVersions('2.0.23', '2.0.24') < 0)
  assert.equal(compareVersions('2.0.24', '2.0.24'), 0)
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0)
})

test('follows SemVer prerelease precedence', () => {
  assert.ok(compareVersions('2.0.24-next', '2.0.24') < 0)
  assert.ok(compareVersions('2.0.24-next.2', '2.0.24-next') > 0)
  assert.ok(compareVersions('2.0.24-beta', '2.0.24-next') < 0)
  assert.equal(compareVersions('2.0.24+build.7', '2.0.24'), 0)
})

test('rejects equal and older versions', () => {
  assert.doesNotThrow(() => assertVersionAdvances('2.0.24', '2.0.23'))
  assert.throws(() => assertVersionAdvances('2.0.23', '2.0.23'), /must advance/)
  assert.throws(() => assertVersionAdvances('2.0.22', '2.0.23'), /must advance/)
})

test('derives the channel from the prerelease tag', () => {
  assert.equal(channelForVersion('2.0.24'), 'stable')
  assert.equal(channelForVersion('2.0.24-beta'), 'beta')
  assert.equal(channelForVersion('2.0.24-beta.1'), 'beta')
  assert.equal(channelForVersion('2.0.24-next'), 'next')
  assert.equal(channelForVersion('2.0.24-next.2'), 'next')
  assert.throws(() => channelForVersion('2.0.24-beta.01'), /does not belong/)
  assert.throws(() => channelForVersion('2.0.24-rc.1'), /does not belong/)
})

test('returns the highest version across v2 and v1 to guard against v1/v2 skew', async () => {
  const skewed = await fetchLiveVersion({
    channel: 'stable',
    fetchImpl: async url => {
      if (url.includes('/api/desktop/v2/stable.json')) return manifestResponse('2.0.24', 'stable')
      return manifestResponse('2.0.25', 'stable')
    },
    timeoutMs: 100,
  })
  assert.equal(skewed, '2.0.25')
})

test('prefers Manifest v2 and falls back to legacy v1 when v2 returns 404', async () => {
  const seen = []
  const version = await fetchLiveVersion({
    channel: 'stable',
    fetchImpl: async url => {
      seen.push(url)
      if (url.includes('/api/desktop/v2/stable.json')) {
        return { status: 404, ok: false, statusText: 'Not Found' }
      }
      return manifestResponse('2.0.25', 'stable')
    },
    timeoutMs: 100,
  })
  assert.equal(version, '2.0.25')
  assert.equal(seen.length, 2)
  assert.match(seen[0], /\/api\/desktop\/v2\/stable\.json/)
  assert.match(seen[1], /\/api\/desktop\/version-stable\.json/)
})

test('rejects malformed versions', () => {
  assert.throws(() => parseVersion('2.0'), /not a canonical SemVer/)
  assert.throws(() => parseVersion('v2.0.24'), /not a canonical SemVer/)
})

test('treats a missing channel manifest as the first publish', async t => {
  const result = await fetchLiveVersion({
    channel: 'stable',
    fetchImpl: async () => ({ status: 404, ok: false, statusText: 'Not Found' }),
    timeoutMs: 100,
  })
  assert.equal(result, null)
  void t
})

test('fails closed on malformed live manifests', async () => {
  await assert.rejects(
    fetchLiveVersion({ channel: 'stable', fetchImpl: async () => ({ status: 200, ok: true, statusText: 'OK', json: async () => ({}) }), timeoutMs: 100 }),
    /missing a version field/,
  )
  await assert.rejects(
    fetchLiveVersion({ channel: 'stable', fetchImpl: async () => ({ status: 200, ok: true, statusText: 'OK', json: async () => ({ version: 'banana' }) }), timeoutMs: 100 }),
    /not a canonical SemVer/,
  )
})

test('enforces the live CDN version through the injected fetch', async () => {
  const logs = []
  const ok = await assertRemoteVersionAdvances({
    version: '2.0.24',
    channel: 'stable',
    fetchImpl: async () => manifestResponse('2.0.23', 'stable'),
    log: message => logs.push(message),
  })
  assert.deepEqual(ok, { candidate: '2.0.24', live: '2.0.23' })
  assert.match(logs.at(-1), /guard passed/)

  await assert.rejects(
    assertRemoteVersionAdvances({
      version: '2.0.24',
      channel: 'stable',
      fetchImpl: async () => manifestResponse('2.0.24', 'stable'),
      log: () => {},
    }),
    /must advance/,
  )
  await assert.rejects(
    assertRemoteVersionAdvances({
      version: '2.0.24',
      channel: 'stable',
      fetchImpl: async () => manifestResponse('2.0.25', 'stable'),
      log: () => {},
    }),
    /must advance/,
  )
})

test('decouples channel admission so plain SemVer can promote to beta then stable', () => {
  assert.equal(assertChannelVersionCompatible('2.0.45', 'beta'), 'beta')
  assert.equal(assertChannelVersionCompatible('2.0.45', 'stable'), 'stable')
  assert.equal(assertChannelVersionCompatible('2.0.45', 'next'), 'next')
  assert.equal(assertChannelVersionCompatible('2.0.45-beta.1', 'beta'), 'beta')
  assert.equal(assertChannelVersionCompatible('2.0.45-beta', 'beta'), 'beta')
  assert.throws(() => assertChannelVersionCompatible('2.0.45-beta.1', 'stable'), /prerelease suffix/)
  assert.throws(() => assertChannelVersionCompatible('2.0.45-next.1', 'beta'), /incompatible/)
  assert.throws(() => assertChannelVersionCompatible('2.0.45-beta.01', 'beta'), /incompatible/)
  assert.throws(() => assertChannelVersionCompatible('2.0.45', 'nightly'), /unknown channel/)
})

test('fetchLiveManifest prefers v2, falls back to v1 on 404, returns null on double 404, and fails closed', async () => {
  const v2Payload = { schemaVersion: 2, product: 'omnimux', version: '2.0.45', channel: 'stable', rollout: { percentage: 10, salt: '2.0.45-stable' } }
  const liveV2 = await fetchLiveManifest({
    channel: 'stable',
    fetchImpl: async url => url.includes('/v2/')
      ? { status: 200, ok: true, statusText: 'OK', json: async () => v2Payload }
      : { status: 404, ok: false, statusText: 'Not Found' },
    timeoutMs: 100,
  })
  assert.equal(liveV2.source, 'v2')
  assert.equal(liveV2.version, '2.0.45')
  assert.equal(liveV2.manifest.rollout.percentage, 10)

  const liveV1 = await fetchLiveManifest({
    channel: 'beta',
    fetchImpl: async url => url.includes('/v2/')
      ? { status: 404, ok: false, statusText: 'Not Found' }
      : manifestResponse('2.0.44-beta.1', 'beta'),
    timeoutMs: 100,
  })
  assert.equal(liveV1.source, 'v1')
  assert.equal(liveV1.version, '2.0.44-beta.1')

  const none = await fetchLiveManifest({
    channel: 'stable',
    fetchImpl: async () => ({ status: 404, ok: false, statusText: 'Not Found' }),
    timeoutMs: 100,
  })
  assert.equal(none, null)

  await assert.rejects(
    fetchLiveManifest({
      channel: 'stable',
      fetchImpl: async () => ({ status: 500, ok: false, statusText: 'Server Error' }),
      timeoutMs: 100,
    }),
    /HTTP 500/,
  )
  await assert.rejects(
    fetchLiveManifest({
      channel: 'stable',
      fetchImpl: async () => ({ status: 200, ok: true, statusText: 'OK', json: async () => { throw new SyntaxError('bad json') } }),
      timeoutMs: 100,
    }),
    /invalid JSON/,
  )
})

test('assertMonotonicRollout enforces non-decreasing percentage and artifact integrity', () => {
  const artifacts = {
    'darwin-arm64': { url: 'https://dl.omnimux.ai/releases/v2.0.45/OmniMux-2.0.45-arm64.dmg', sha256: 'a'.repeat(64), size: 100 },
  }
  const live = {
    source: 'v2',
    version: '2.0.45',
    channel: 'stable',
    manifest: { schemaVersion: 2, version: '2.0.45', channel: 'stable', rollout: { percentage: 10, salt: '2.0.45-stable' }, artifacts },
  }
  assert.deepEqual(
    assertMonotonicRollout({ candidateVersion: '2.0.45', candidateRollout: 30, candidateArtifacts: artifacts, liveManifest: live }),
    { version: '2.0.45', beforePercentage: 10, afterPercentage: 30, changed: true },
  )
  assert.deepEqual(
    assertMonotonicRollout({ candidateVersion: '2.0.45', candidateRollout: 10, candidateArtifacts: artifacts, liveManifest: live }),
    { version: '2.0.45', beforePercentage: 10, afterPercentage: 10, changed: false },
  )
  assert.throws(
    () => assertMonotonicRollout({ candidateVersion: '2.0.45', candidateRollout: 5, liveManifest: live }),
    /cannot decrease/,
  )
  assert.throws(
    () => assertMonotonicRollout({ candidateVersion: '2.0.46', candidateRollout: 30, liveManifest: live }),
    /version mismatch/,
  )
  assert.throws(
    () => assertMonotonicRollout({ candidateVersion: '2.0.45', candidateRollout: 30, liveManifest: { ...live, source: 'v1' } }),
    /requires a live Manifest v2/,
  )
  assert.throws(
    () => assertMonotonicRollout({
      candidateVersion: '2.0.45',
      candidateRollout: 30,
      candidateArtifacts: { 'darwin-arm64': { ...artifacts['darwin-arm64'], sha256: 'b'.repeat(64) } },
      liveManifest: live,
    }),
    /artifact drift/,
  )
  assert.throws(
    () => assertMonotonicRollout({
      candidateVersion: '2.0.45',
      candidateRollout: 30,
      candidateArtifacts: {},
      liveManifest: live,
    }),
    /unexpected extra target/,
  )
})

test('fetchLiveManifest detects v1-ahead-of-v2 skew and rejects wrong product header', async () => {
  const skewed = await fetchLiveManifest({
    channel: 'stable',
    fetchImpl: async url => url.includes('/v2/')
      ? { status: 200, ok: true, statusText: 'OK', json: async () => ({ schemaVersion: 2, product: 'omnimux', version: '2.0.44', channel: 'stable' }) }
      : manifestResponse('2.0.45', 'stable'),
    timeoutMs: 100,
  })
  assert.equal(skewed.source, 'v1')
  assert.equal(skewed.version, '2.0.45')
  assert.equal(skewed.skewedFromV2, '2.0.44')

  await assert.rejects(
    fetchLiveManifest({
      channel: 'stable',
      fetchImpl: async url => url.includes('/v2/')
        ? { status: 200, ok: true, statusText: 'OK', json: async () => ({ schemaVersion: 2, product: 'other', version: '2.0.44', channel: 'stable' }) }
        : { status: 404, ok: false, statusText: 'Not Found' },
      timeoutMs: 100,
    }),
    /expected omnimux/,
  )
})

test('assertStopBleedRollback requires explicit reason, matching live version, and strictly older target', () => {
  const live = { source: 'v2', version: '2.0.45', channel: 'stable', manifest: { version: '2.0.45' } }
  assert.deepEqual(
    assertStopBleedRollback({ targetVersion: '2.0.44', expectedLiveVersion: '2.0.45', liveManifest: live, reason: 'critical startup crash regression' }),
    { expectedLiveVersion: '2.0.45', targetVersion: '2.0.44', reason: 'critical startup crash regression' },
  )
  assert.throws(
    () => assertStopBleedRollback({ targetVersion: '2.0.44', expectedLiveVersion: '2.0.45', liveManifest: live, reason: 'too short' }),
    /explicit --reason/,
  )
  assert.throws(
    () => assertStopBleedRollback({ targetVersion: '2.0.44', expectedLiveVersion: '2.0.46', liveManifest: live, reason: 'critical startup crash regression' }),
    /live version mismatch/,
  )
  assert.throws(
    () => assertStopBleedRollback({ targetVersion: '2.0.45', expectedLiveVersion: '2.0.45', liveManifest: live, reason: 'critical startup crash regression' }),
    /strictly older/,
  )
  assert.throws(
    () => assertStopBleedRollback({ targetVersion: '2.0.44', expectedLiveVersion: '2.0.45', liveManifest: null, reason: 'critical startup crash regression' }),
    /existing live channel manifest/,
  )
})
