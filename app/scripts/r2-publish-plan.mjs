#!/usr/bin/env node
/**
 * Deterministic input validator and step planner for `.github/workflows/r2-publish.yml`.
 *
 * Keeps channel admission, canary defaults, release-branch version locks,
 * `stop-bleed` rollback preconditions, and `dry_run` boundaries out of ad-hoc
 * YAML shell blocks so they are unit-tested alongside the release scripts.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  assertChannelVersionCompatible,
  compareVersions,
  parseRolloutPercentage,
  parseVersion,
} from './verify-version-advance.mjs'

const VALID_MODES = new Set(['publish', 'partial', 'rollout', 'stop-bleed'])
const VALID_CHANNELS = new Set(['beta', 'stable'])
const VALID_URGENCIES = new Set(['normal', 'critical'])

function parseBool(value, fallback = false) {
  if (typeof value === 'boolean') return value
  const trimmed = String(value ?? '').trim().toLowerCase()
  if (!trimmed) return fallback
  if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes') return true
  if (trimmed === 'false' || trimmed === '0' || trimmed === 'no') return false
  throw new Error(`invalid boolean input: ${JSON.stringify(value)}`)
}

function stripLeadingV(raw) {
  return String(raw ?? '').trim().replace(/^v/u, '')
}

/**
 * Validate and normalize cloud `r2-publish.yml` dispatch inputs into workflow outputs.
 */
export function planCloudR2Publish(inputs = {}) {
  const mode = String(inputs.mode ?? 'publish').trim()
  if (!VALID_MODES.has(mode)) {
    throw new Error(`invalid mode ${JSON.stringify(mode)}; expected publish, partial, rollout, or stop-bleed`)
  }
  const channel = String(inputs.channel ?? 'beta').trim()
  if (!VALID_CHANNELS.has(channel)) {
    throw new Error(`invalid channel ${JSON.stringify(channel)}; expected beta or stable`)
  }
  const version = stripLeadingV(inputs.version)
  if (!version) throw new Error('version input is required')
  parseVersion(version)
  assertChannelVersionCompatible(version, channel)

  const urgency = String(inputs.urgency ?? 'normal').trim() || 'normal'
  if (!VALID_URGENCIES.has(urgency)) {
    throw new Error(`invalid urgency ${JSON.stringify(urgency)}; expected normal or critical`)
  }

  const dryRun = parseBool(inputs.dryRun, false)
  const skipPurge = parseBool(inputs.skipPurge, false)
  if (dryRun && (mode === 'publish' || mode === 'partial')) {
    throw new Error('dry_run is supported only for rollout and stop-bleed modes')
  }

  const rawExpectedLive = stripLeadingV(inputs.expectedLiveVersion)
  const reason = String(inputs.reason ?? '').trim()
  if (mode === 'stop-bleed') {
    if (!rawExpectedLive) throw new Error('expected_live_version is required for stop-bleed')
    parseVersion(rawExpectedLive)
    assertChannelVersionCompatible(rawExpectedLive, channel)
    if (compareVersions(version, rawExpectedLive) >= 0) {
      throw new Error(`stop-bleed target version (${version}) must be strictly older than expected_live_version (${rawExpectedLive})`)
    }
    if (reason.replace(/\s+/gu, '').length < 10) {
      throw new Error('stop-bleed requires an explicit reason (at least 10 non-whitespace chars)')
    }
  }

  const targetRef = String(inputs.targetRef ?? 'refs/heads/main').trim()
  const pkgVersion = stripLeadingV(inputs.pkgVersion)
  if (targetRef !== 'refs/heads/main') {
    const match = /^refs\/heads\/release\/v(.+)$/u.exec(targetRef)
    if (!match) {
      throw new Error(`R2 publish must run from main or release/v<semver>; github.ref=${targetRef}`)
    }
    const branchVer = match[1]
    parseVersion(branchVer)
    if (pkgVersion && branchVer !== pkgVersion) {
      throw new Error(`release branch version '${branchVer}' does not match dsh-desktop-next/package.json version '${pkgVersion}'`)
    }
    if (mode === 'stop-bleed') {
      if (branchVer !== rawExpectedLive) {
        throw new Error(`release branch version '${branchVer}' must match expected_live_version '${rawExpectedLive}' for stop-bleed`)
      }
    } else if (branchVer !== version) {
      throw new Error(`release branch version '${branchVer}' does not match requested version '${version}'`)
    }
  }

  const rawRollout = String(inputs.rolloutPercentage ?? '').trim()
  let rolloutPercentage = ''
  if (mode === 'publish') {
    rolloutPercentage = rawRollout
      ? String(parseRolloutPercentage(rawRollout))
      : (channel === 'stable' ? '10' : '100')
  } else if (mode === 'rollout') {
    if (!rawRollout) throw new Error('rollout_percentage is required for rollout mode')
    rolloutPercentage = String(parseRolloutPercentage(rawRollout))
  }

  const minSupportedVersion = stripLeadingV(inputs.minSupportedVersion)
  if (minSupportedVersion) {
    parseVersion(minSupportedVersion)
    if ((mode === 'publish' || mode === 'rollout') && compareVersions(minSupportedVersion, version) > 0) {
      throw new Error(`min_supported_version (${minSupportedVersion}) cannot be newer than version (${version})`)
    }
  }

  return {
    mode,
    channel,
    version,
    rollout_percentage: rolloutPercentage,
    min_supported_version: minSupportedVersion,
    urgency,
    expected_live_version: mode === 'stop-bleed' ? rawExpectedLive : '',
    reason: mode === 'stop-bleed' ? reason : '',
    dry_run: dryRun,
    skip_purge: skipPurge,
    sync_market: mode === 'publish' && channel === 'stable',
    needs_release_download: mode === 'publish' || mode === 'partial',
    needs_purge: !skipPurge && !dryRun && mode !== 'partial',
  }
}

function writeGithubOutput(filePath, plan) {
  const lines = []
  for (const [key, rawValue] of Object.entries(plan)) {
    const value = String(rawValue)
    if (value.includes('\n') || value.includes('\r')) {
      const delimiter = `EOF_${randomUUID().replace(/-/gu, '')}`
      lines.push(`${key}<<${delimiter}\n${value}\n${delimiter}`)
    } else {
      lines.push(`${key}=${value}`)
    }
  }
  appendFileSync(filePath, `${lines.join('\n')}\n`, 'utf8')
}

function main() {
  const plan = planCloudR2Publish({
    mode: process.env.INPUT_MODE,
    channel: process.env.INPUT_CHANNEL,
    version: process.env.INPUT_VERSION,
    rolloutPercentage: process.env.INPUT_ROLLOUT_PERCENTAGE,
    minSupportedVersion: process.env.INPUT_MIN_SUPPORTED_VERSION,
    urgency: process.env.INPUT_URGENCY,
    expectedLiveVersion: process.env.INPUT_EXPECTED_LIVE_VERSION,
    reason: process.env.INPUT_REASON,
    dryRun: process.env.INPUT_DRY_RUN,
    skipPurge: process.env.INPUT_SKIP_PURGE,
    targetRef: process.env.TARGET_REF,
    pkgVersion: process.env.PKG_VERSION,
  })
  const outputPath = process.env.GITHUB_OUTPUT
  if (outputPath) {
    writeGithubOutput(outputPath, plan)
  }
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`)
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`r2-publish-plan: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
