#!/usr/bin/env node
/**
 * Reject any CDN publish whose version is not strictly newer than the live one,
 * validate decoupled channel/version admission, guard monotonic same-version
 * rollouts, and enforce audited emergency stop-bleed feed rollbacks.
 *
 * Usage:
 *   node scripts/verify-version-advance.mjs --version 2.0.24
 *   node scripts/verify-version-advance.mjs --version 2.0.24 --channel beta
 *   node scripts/verify-version-advance.mjs --mode rollout --version 2.0.24 --channel stable --rollout-percentage 30
 *   node scripts/verify-version-advance.mjs --mode stop-bleed --channel stable --expected-live-version 2.0.25 --version 2.0.24 --reason "critical startup crash"
 */

import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

/** Channels the desktop clients can request. */
const CHANNELS = ['stable', 'beta', 'next']
const DEFAULT_BASE_URL = 'https://dl.omnimux.ai'

/**
 * Parse a canonical `x.y.z[-prerelease][+build]` version.
 * @param {string} version
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] }}
 */
export function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(String(version))
  if (match === null) throw new Error(`not a canonical SemVer version: ${JSON.stringify(version)}`)
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/** Compare one prerelease identifier pair using SemVer precedence rules. */
function compareIdentifier(left, right) {
  const leftNumeric = /^\d+$/u.test(left)
  const rightNumeric = /^\d+$/u.test(right)
  if (leftNumeric && rightNumeric) return Number(left) - Number(right)
  if (leftNumeric) return -1
  if (rightNumeric) return 1
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * Compare two canonical versions. Returns <0, 0, or >0 like a sort comparator.
 * Build metadata is ignored, as SemVer requires.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  // A version without a prerelease has higher precedence than any prerelease.
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = a.prerelease[index]
    const rightPart = b.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const compared = compareIdentifier(leftPart, rightPart)
    if (compared !== 0) return compared
  }
  return 0
}

/**
 * Resolve the update channel from a version's prerelease tag.
 * @param {string} version
 * @returns {'stable' | 'beta' | 'next'}
 */
export function channelForVersion(version) {
  const { prerelease } = parseVersion(version)
  if (prerelease.length === 0) return 'stable'
  const [head, second] = prerelease
  const validNumericSuffix = prerelease.length === 1 || (prerelease.length === 2 && /^(?:0|[1-9]\d*)$/u.test(second))
  if (head === 'beta' && validNumericSuffix) return 'beta'
  if (head === 'next' && validNumericSuffix) return 'next'
  throw new Error(`${version} does not belong to the stable, beta, or next channel`)
}

/**
 * Validate whether a version may be promoted to the given target update channel.
 *
 * Decouples target channel from SemVer suffix for build-once / promote-many:
 *   - `stable`: plain `x.y.z` only (no prerelease suffix).
 *   - `beta`:   plain `x.y.z` (same-artifact promotion) OR `x.y.z-beta[.n]`.
 *   - `next`:   plain `x.y.z` (same-artifact promotion) OR `x.y.z-next[.n]`.
 * @param {string} version
 * @param {string} channel
 * @returns {'stable' | 'beta' | 'next'}
 */
export function assertChannelVersionCompatible(version, channel) {
  if (!CHANNELS.includes(channel)) {
    throw new Error(`unknown channel ${JSON.stringify(channel)}; use stable, beta, or next`)
  }
  const { prerelease } = parseVersion(version)
  if (prerelease.length === 0) return channel
  if (channel === 'stable') {
    throw new Error(`${version} carries a prerelease suffix and cannot be promoted to stable`)
  }
  const [head, second] = prerelease
  const validNumericSuffix = prerelease.length === 1 || (prerelease.length === 2 && /^(?:0|[1-9]\d*)$/u.test(second))
  if (head === channel && validNumericSuffix) return channel
  throw new Error(`${version} is incompatible with target channel ${channel}`)
}

/**
 * Throw unless `candidate` is strictly newer than `live`.
 * @param {string} candidate Version about to be published.
 * @param {string} live Version currently served by the CDN.
 */
export function assertVersionAdvances(candidate, live) {
  const comparison = compareVersions(candidate, live)
  if (comparison <= 0) {
    throw new Error(
      `CDN version must advance: refusing to publish ${candidate} because the live version is ${live} (equal or older versions would be a production downgrade)`,
    )
  }
  return { candidate, live, comparison }
}

/**
 * Parse a rollout percentage integer strictly within 0..100.
 * @param {number | string} value
 * @returns {number}
 */
export function parseRolloutPercentage(value) {
  let percentage
  if (typeof value === 'number') {
    percentage = value
  } else if (typeof value === 'string' && /^(?:0|[1-9]\d*)$/u.test(value.trim())) {
    percentage = Number(value.trim())
  } else {
    percentage = Number.NaN
  }
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100) {
    throw new Error(`rolloutPercentage must be an integer between 0 and 100 (received ${String(value)})`)
  }
  return percentage
}

/**
 * Guard monotonic same-version rollout updates (`10 -> 30 -> 100`).
 * Rejects missing v2 manifests, live version mismatches, decreases, and artifact drift.
 */
export function assertMonotonicRollout({ candidateVersion, candidateRollout, candidateArtifacts, liveManifest }) {
  parseVersion(candidateVersion)
  const afterPercentage = parseRolloutPercentage(candidateRollout)
  if (!liveManifest || liveManifest.source !== 'v2' || !liveManifest.manifest) {
    throw new Error('monotonic rollout requires a live Manifest v2 entry for this channel')
  }
  if (liveManifest.version !== candidateVersion) {
    throw new Error(
      `rollout version mismatch: live version is ${liveManifest.version}, expected ${candidateVersion} (rollout only adjusts an already-published version)`,
    )
  }
  const rawBefore = liveManifest.manifest.rollout?.percentage
  const beforePercentage = rawBefore === undefined ? 100 : parseRolloutPercentage(rawBefore)
  if (afterPercentage < beforePercentage) {
    throw new Error(
      `rollout percentage cannot decrease from ${String(beforePercentage)}% to ${String(afterPercentage)}%; use stop-bleed rollback instead of lowering rollout`,
    )
  }
  if (candidateArtifacts !== undefined && candidateArtifacts !== null) {
    const liveArtifacts = liveManifest.manifest.artifacts ?? {}
    for (const [target, expected] of Object.entries(candidateArtifacts)) {
      const actual = liveArtifacts[target]
      if (!actual) {
        throw new Error(`rollout artifact drift: live manifest is missing target ${target}`)
      }
      const expectedSha = String(expected.sha256 ?? '').trim().toLowerCase()
      const actualSha = String(actual.sha256 ?? '').trim().toLowerCase()
      if (actual.url !== expected.url || actualSha !== expectedSha || actual.size !== expected.size) {
        throw new Error(`rollout artifact drift detected for ${target}: live artifact does not match candidate`)
      }
    }
    for (const target of Object.keys(liveArtifacts)) {
      if (!Object.hasOwn(candidateArtifacts, target)) {
        throw new Error(`rollout artifact drift: live manifest contains unexpected extra target ${target}`)
      }
    }
  }
  return {
    version: candidateVersion,
    beforePercentage,
    afterPercentage,
    changed: afterPercentage > beforePercentage,
  }
}

/**
 * Guard audited emergency feed stop-bleed rollbacks.
 * Already-updated clients never auto-downgrade; this only stops un-updated clients
 * from receiving the faulty version until a higher forward-fix ships.
 */
export function assertStopBleedRollback({ targetVersion, expectedLiveVersion, liveManifest, reason }) {
  parseVersion(targetVersion)
  parseVersion(expectedLiveVersion)
  const trimmedReason = typeof reason === 'string' ? reason.trim() : ''
  if (trimmedReason.replace(/\s+/gu, '').length < 10) {
    throw new Error('stop-bleed rollback requires an explicit --reason (at least 10 non-whitespace characters)')
  }
  if (!liveManifest) {
    throw new Error('stop-bleed rollback requires an existing live channel manifest')
  }
  if (liveManifest.version !== expectedLiveVersion) {
    throw new Error(
      `stop-bleed live version mismatch: live is ${liveManifest.version}, expected ${expectedLiveVersion} (possible concurrent publish drift)`,
    )
  }
  if (compareVersions(targetVersion, expectedLiveVersion) >= 0) {
    throw new Error(
      `stop-bleed rollback must target a strictly older version than ${expectedLiveVersion} (got ${targetVersion})`,
    )
  }
  return {
    expectedLiveVersion,
    targetVersion,
    reason: trimmedReason,
  }
}

async function fetchManifestPayload({ url, channel, expectV2, fetchImpl, timeoutMs }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetchImpl(url, {
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GET ${url} failed: HTTP ${String(response.status)} ${response.statusText}`)
  let manifest
  try {
    manifest = await response.json()
  } catch (cause) {
    throw new Error(`GET ${url} returned invalid JSON`, { cause })
  }
  if (typeof manifest?.version !== 'string' || manifest.version.length === 0) {
    throw new Error(`GET ${url} is missing a version field`)
  }
  if (expectV2 && manifest.schemaVersion !== 2) {
    throw new Error(`GET ${url} does not declare schemaVersion 2`)
  }
  if (expectV2 && manifest.product !== 'omnimux') {
    throw new Error(`GET ${url} reports product ${String(manifest.product)}, expected omnimux`)
  }
  if (manifest.channel !== undefined && manifest.channel !== channel) {
    throw new Error(`GET ${url} reports channel ${String(manifest.channel)}, expected ${channel}`)
  }
  if (expectV2 && manifest.channel !== channel) {
    throw new Error(`GET ${url} is missing expected channel ${channel}`)
  }
  parseVersion(manifest.version)
  return manifest
}

/**
 * Fetch the active live channel manifest, querying both v2 and legacy v1 in
 * parallel to detect v1/v2 skew (returning whichever reports the higher SemVer,
 * preferring v2 on ties). Non-404 errors and malformed JSON fail closed.
 */
export async function fetchLiveManifest({ channel, baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch, timeoutMs = 20_000 }) {
  if (!CHANNELS.includes(channel)) throw new Error(`unknown channel ${JSON.stringify(channel)}; use stable, beta, or next`)
  const origin = baseUrl.replace(/\/$/u, '')
  const bust = String(Date.now())
  const [v2, v1] = await Promise.all([
    fetchManifestPayload({
      url: `${origin}/api/desktop/v2/${channel}.json?verify=${bust}`,
      channel,
      expectV2: true,
      fetchImpl,
      timeoutMs,
    }),
    fetchManifestPayload({
      url: `${origin}/api/desktop/version-${channel}.json?verify=${bust}`,
      channel,
      expectV2: false,
      fetchImpl,
      timeoutMs,
    }),
  ])
  if (v2 !== null && v1 !== null) {
    if (compareVersions(v1.version, v2.version) > 0) {
      return { source: 'v1', version: v1.version, channel, manifest: v1, skewedFromV2: v2.version }
    }
    return { source: 'v2', version: v2.version, channel, manifest: v2, ...(v1.version !== v2.version ? { skewedFromV1: v1.version } : {}) }
  }
  if (v2 !== null) return { source: 'v2', version: v2.version, channel, manifest: v2 }
  if (v1 !== null) return { source: 'v1', version: v1.version, channel, manifest: v1 }
  return null
}

async function fetchChannelManifestVersion({ url, channel, fetchImpl, timeoutMs }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let response
  try {
    response = await fetchImpl(url, {
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`GET ${url} failed: HTTP ${String(response.status)} ${response.statusText}`)
  let manifest
  try {
    manifest = await response.json()
  } catch (cause) {
    throw new Error(`GET ${url} returned invalid JSON`, { cause })
  }
  if (typeof manifest?.version !== 'string' || manifest.version.length === 0) {
    throw new Error(`GET ${url} is missing a version field`)
  }
  if (manifest.channel !== undefined && manifest.channel !== channel) {
    throw new Error(`GET ${url} reports channel ${String(manifest.channel)}, expected ${channel}`)
  }
  // Validate the live value now so a malformed manifest fails closed instead of
  // making every future comparison look like "unknown".
  parseVersion(manifest.version)
  return manifest.version
}

/**
 * Fetch the live channel manifests (both v2 and legacy v1, tolerating 404 on
 * either) and return the highest published version. Checking both prevents
 * v1/v2 skew after a partial failure from allowing a downgrade on either endpoint.
 * Any non-404 failure fails closed.
 * @param {{ channel: string, baseUrl?: string, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 * @returns {Promise<string | null>}
 */
export async function fetchLiveVersion({ channel, baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch, timeoutMs = 20_000 }) {
  if (!CHANNELS.includes(channel)) throw new Error(`unknown channel ${JSON.stringify(channel)}; use stable, beta, or next`)
  const origin = baseUrl.replace(/\/$/u, '')
  const bust = String(Date.now())
  const [v2Version, v1Version] = await Promise.all([
    fetchChannelManifestVersion({
      url: `${origin}/api/desktop/v2/${channel}.json?verify=${bust}`,
      channel,
      fetchImpl,
      timeoutMs,
    }),
    fetchChannelManifestVersion({
      url: `${origin}/api/desktop/version-${channel}.json?verify=${bust}`,
      channel,
      fetchImpl,
      timeoutMs,
    }),
  ])
  if (v2Version === null) return v1Version
  if (v1Version === null) return v2Version
  return compareVersions(v2Version, v1Version) >= 0 ? v2Version : v1Version
}

/**
 * Enforce the advance rule against the live CDN manifest of the version's channel.
 * @param {{ version: string, channel?: string, baseUrl?: string, fetchImpl?: typeof fetch, log?: (message: string) => void }} options
 */
export async function assertRemoteVersionAdvances({ version, channel, baseUrl = DEFAULT_BASE_URL, fetchImpl = fetch, log = console.log }) {
  const resolvedChannel = channel ?? channelForVersion(version)
  const live = await fetchLiveVersion({ channel: resolvedChannel, baseUrl, fetchImpl })
  if (live === null) {
    log(`CDN version guard: no live ${resolvedChannel} manifest yet; allowing first publish ${version}`)
    return { candidate: version, live: null }
  }
  assertVersionAdvances(version, live)
  log(`CDN version guard passed: live ${resolvedChannel} ${live} < candidate ${version}`)
  return { candidate: version, live }
}

function parseArgs(argv) {
  const value = flag => {
    const index = argv.indexOf(flag)
    if (index === -1) return undefined
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`${flag} requires a value`)
    }
    return next
  }
  return {
    mode: value('--mode') ?? 'publish',
    version: value('--version'),
    channel: value('--channel'),
    rolloutPercentage: value('--rollout-percentage'),
    expectedLiveVersion: value('--expected-live-version'),
    reason: value('--reason'),
    baseUrl: value('--base-url') ?? process.env.OMNIMUX_DIST_BASE_URL ?? DEFAULT_BASE_URL,
    json: argv.includes('--json'),
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.version) throw new Error('--version is required')
  const channel = args.channel ?? channelForVersion(args.version)
  let result
  if (args.mode === 'publish') {
    assertChannelVersionCompatible(args.version, channel)
    result = {
      ok: true,
      mode: 'publish',
      channel,
      ...(await assertRemoteVersionAdvances({
        version: args.version,
        channel,
        baseUrl: args.baseUrl,
        log: args.json ? () => undefined : console.log,
      })),
    }
  } else if (args.mode === 'rollout') {
    if (args.rolloutPercentage === undefined) throw new Error('--rollout-percentage is required for --mode rollout')
    assertChannelVersionCompatible(args.version, channel)
    const liveManifest = await fetchLiveManifest({ channel, baseUrl: args.baseUrl })
    result = {
      ok: true,
      mode: 'rollout',
      channel,
      ...assertMonotonicRollout({
        candidateVersion: args.version,
        candidateRollout: args.rolloutPercentage,
        liveManifest,
      }),
    }
  } else if (args.mode === 'stop-bleed') {
    if (!args.expectedLiveVersion) throw new Error('--expected-live-version is required for --mode stop-bleed')
    assertChannelVersionCompatible(args.version, channel)
    const liveManifest = await fetchLiveManifest({ channel, baseUrl: args.baseUrl })
    result = {
      ok: true,
      mode: 'stop-bleed',
      channel,
      ...assertStopBleedRollback({
        targetVersion: args.version,
        expectedLiveVersion: args.expectedLiveVersion,
        liveManifest,
        reason: args.reason,
      }),
    }
  } else {
    throw new Error(`unknown --mode ${JSON.stringify(args.mode)}; use publish, rollout, or stop-bleed`)
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } else if (args.mode !== 'publish') {
    console.log(`CDN ${args.mode} guard passed (${channel}): ${JSON.stringify(result)}`)
  }
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
