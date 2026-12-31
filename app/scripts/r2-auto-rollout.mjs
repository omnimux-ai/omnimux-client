#!/usr/bin/env node
/**
 * Fail-closed automated progressive rollout evaluator for OmniMux desktop R2 feeds.
 *
 * Advances a channel monotonically (`10% -> 30% -> 100%`) only when all safety
 * gates pass: operator pause flag, Manifest v2 + Ed25519 signature + v1 parity +
 * 3-platform artifact HEAD sizes, no persisted `stop-bleed` halt state, zero open
 * `release-blocker` issues, passing authoritative `desktop-packaged-smoke.yml`
 * run, elapsed soak window (from `rollout.stageUpdatedAt` falling back to
 * `publishedAt`), and daytime business window (`09:00-22:00 Asia/Shanghai`).
 *
 * Usage:
 *   node scripts/r2-auto-rollout.mjs [--channel stable] [--dry-run] [--json]
 *     [--soak-10-to-30-hours 12] [--soak-30-to-100-hours 12]
 *     [--window-start-hour 9] [--window-end-hour 22] [--timezone Asia/Shanghai]
 *     [--require-signature] [--repo owner/name]
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rolloutStateKey } from './r2-dist-sync.mjs'
import { parseSignatureEnvelope, verifyManifestBytes } from './sign-release-manifest.mjs'
import { assertChannelVersionCompatible, parseVersion } from './verify-version-advance.mjs'

const DEFAULT_BASE_URL = 'https://dl.omnimux.ai'
const DEFAULT_GITHUB_API_URL = 'https://api.github.com'
const DEFAULT_REPO = 'omnimux-ai/omnimux-client'
const DEFAULT_SMOKE_WORKFLOW = 'desktop-packaged-smoke.yml'
const DEFAULT_TIMEZONE = 'Asia/Shanghai'
const DEFAULT_MAIN_SMOKE_MAX_AGE_HOURS = 48
const MAX_BLOCKER_PAGES = 10
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u
const REQUIRED_ARTIFACT_TARGETS = Object.freeze(['darwin-arm64', 'darwin-x64', 'win32-x64'])

export function parseBool(value, fallback = false) {
  if (typeof value === 'boolean') return value
  const trimmed = String(value ?? '').trim().toLowerCase()
  if (!trimmed) return fallback
  if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes') return true
  if (trimmed === 'false' || trimmed === '0' || trimmed === 'no') return false
  throw new Error(`invalid boolean value: ${JSON.stringify(value)}`)
}

function parseNonNegativeNumber(raw, name, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback
  const num = Number(String(raw).trim())
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`${name} must be a non-negative finite number (received ${JSON.stringify(raw)})`)
  }
  return num
}

function parseHour(raw, name, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback
  const num = Number(String(raw).trim())
  if (!Number.isInteger(num) || num < 0 || num > 24) {
    throw new Error(`${name} must be an integer hour 0..24 (received ${JSON.stringify(raw)})`)
  }
  return num
}

/**
 * Restrict GitHub API overrides to the official origin or loopback HTTP servers
 * so bearer tokens cannot be redirected to arbitrary hosts.
 */
export function resolveGithubApiBaseUrl(rawOverride = process.env.GITHUB_API_BASE_URL) {
  const trimmed = typeof rawOverride === 'string' ? rawOverride.trim() : ''
  if (!trimmed) return DEFAULT_GITHUB_API_URL
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch (cause) {
    throw new Error(`GITHUB_API_BASE_URL is not a valid URL: ${trimmed}`, { cause })
  }
  const isOfficial = parsed.protocol === 'https:' && parsed.hostname === 'api.github.com'
  const isLoopback = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  if (!isOfficial && !isLoopback) {
    throw new Error('GITHUB_API_BASE_URL must target https://api.github.com or loopback http://127.0.0.1 / http://localhost')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('GITHUB_API_BASE_URL must not include credentials, query parameters, or fragments')
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/u, '')
}

/** Resolve integer local hour (0..23) in an IANA timezone. */
export function getLocalHour(now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const date = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(date.getTime())) {
    throw new Error(`invalid date passed to getLocalHour: ${String(now)}`)
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const hourStr = parts.find(part => part.type === 'hour')?.value
  const parsed = Number(hourStr)
  if (!Number.isInteger(parsed)) {
    throw new Error(`could not format local hour for timezone ${timeZone}`)
  }
  // Some ICU builds emit "24" for midnight even with h23.
  return parsed === 24 ? 0 : parsed
}

/** Half-open daytime business window check: `startHour <= localHour < endHour`. */
export function isWithinBusinessWindow(localHour, startHour = 9, endHour = 22) {
  if (startHour < endHour) {
    return localHour >= startHour && localHour < endHour
  }
  if (startHour > endHour) {
    return localHour >= startHour || localHour < endHour
  }
  return false
}

/** Map the current percentage onto the next monotonic target stage and soak duration. */
export function nextRolloutStep(currentPercentage, { soak10To30Hours = 12, soak30To100Hours = 12 } = {}) {
  if (!Number.isInteger(currentPercentage) || currentPercentage < 0 || currentPercentage > 100) {
    throw new Error(`currentPercentage must be an integer 0..100 (received ${String(currentPercentage)})`)
  }
  if (currentPercentage === 100) {
    return { done: true, parked: false, nextPercentage: 100, requiredHours: 0 }
  }
  if (currentPercentage === 0) {
    return { done: false, parked: true, nextPercentage: 0, requiredHours: 0 }
  }
  if (currentPercentage < 30) {
    return { done: false, parked: false, nextPercentage: 30, requiredHours: soak10To30Hours }
  }
  return { done: false, parked: false, nextPercentage: 100, requiredHours: soak30To100Hours }
}

function runTimestampMs(run) {
  const raw = run?.updated_at ?? run?.run_started_at ?? run?.created_at ?? ''
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Select the authoritative completed `desktop-packaged-smoke.yml` run.
 * Priority: matching `release/v<version>` branch or release commit SHA over `main`.
 * Fails closed when no completed non-PR run exists or the authoritative run failed.
 */
export function selectAuthoritativeSmokeRun({
  version,
  releaseCommitSha,
  runs,
  now,
  maxMainSmokeAgeHours = DEFAULT_MAIN_SMOKE_MAX_AGE_HOURS,
}) {
  if (!Array.isArray(runs)) {
    return { ok: false, source: 'none', reason: 'smoke-runs-invalid', run: null }
  }
  const completedNonPr = runs
    .filter(run => run && run.status === 'completed' && run.event !== 'pull_request')
    .sort((a, b) => runTimestampMs(b) - runTimestampMs(a))

  const releaseBranch = `release/v${version}`
  const isReleaseMatch = run => (
    run.head_branch === releaseBranch
    || (typeof releaseCommitSha === 'string' && releaseCommitSha.length >= 7 && run.head_sha === releaseCommitSha)
  )
  const isMainMatch = run => (
    run.head_branch === 'main'
    && (run.event === 'schedule' || run.event === 'workflow_dispatch' || run.event === 'push')
  )

  const nowMs = now === undefined ? NaN : (now instanceof Date ? now.getTime() : Date.parse(String(now)))

  const pickBest = (candidates, source) => {
    if (candidates.length === 0) return null
    const nonCancelled = candidates.find(run => run.conclusion !== 'cancelled')
    const chosen = nonCancelled ?? candidates[0]
    let ok = chosen.conclusion === 'success'
    let reason = ok ? 'smoke-passed' : `smoke-${String(chosen.conclusion || 'unknown')}`
    if (ok && source === 'main-scheduled' && Number.isFinite(nowMs) && Number.isFinite(maxMainSmokeAgeHours) && maxMainSmokeAgeHours > 0) {
      const runMs = runTimestampMs(chosen)
      if (!runMs || (nowMs - runMs) > maxMainSmokeAgeHours * 3_600_000) {
        ok = false
        reason = 'smoke-stale'
      }
    }
    return {
      ok,
      source,
      reason,
      run: {
        id: chosen.id ?? null,
        htmlUrl: chosen.html_url ?? null,
        headBranch: chosen.head_branch ?? null,
        headSha: chosen.head_sha ?? null,
        event: chosen.event ?? null,
        conclusion: chosen.conclusion ?? null,
        updatedAt: chosen.updated_at ?? chosen.created_at ?? null,
      },
    }
  }

  return pickBest(completedNonPr.filter(isReleaseMatch), 'release-branch')
    ?? pickBest(completedNonPr.filter(isMainMatch), 'main-scheduled')
    ?? { ok: false, source: 'none', reason: 'no-completed-smoke-run', run: null }
}

function validateManifestShape(liveManifest, channel) {
  if (!liveManifest || typeof liveManifest !== 'object') {
    return 'missing live Manifest v2'
  }
  if (liveManifest.schemaVersion !== 2 || liveManifest.product !== 'omnimux') {
    return 'invalid Manifest v2 header'
  }
  if (liveManifest.channel !== channel) {
    return `Manifest v2 channel mismatch (${String(liveManifest.channel)} != ${channel})`
  }
  if (liveManifest.urgency !== 'normal' && liveManifest.urgency !== 'critical') {
    return `invalid urgency (${String(liveManifest.urgency)})`
  }
  if (typeof liveManifest.publishedAt !== 'string' || !Number.isFinite(Date.parse(liveManifest.publishedAt))) {
    return `invalid publishedAt (${String(liveManifest.publishedAt)})`
  }
  try {
    parseVersion(liveManifest.version)
    assertChannelVersionCompatible(liveManifest.version, channel)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  const pct = liveManifest.rollout?.percentage
  if (typeof pct !== 'number' || !Number.isInteger(pct) || pct < 0 || pct > 100) {
    return `invalid rollout.percentage (${String(pct)})`
  }
  return null
}

/**
 * Pure fail-closed decision engine evaluating all progressive rollout gates.
 */
export function evaluateAutoRollout({
  now = new Date(),
  channel = 'stable',
  liveManifest,
  liveV1,
  signatureCheck,
  artifactsCheck,
  rolloutState,
  openBlockerIssues,
  smokeCheck,
  paused = false,
  config = {},
}) {
  const soak10To30Hours = config.soak10To30Hours ?? 12
  const soak30To100Hours = config.soak30To100Hours ?? 12
  const windowStartHour = config.windowStartHour ?? 9
  const windowEndHour = config.windowEndHour ?? 22
  const timeZone = config.timeZone ?? DEFAULT_TIMEZONE
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowMs = nowDate.getTime()

  const gates = []
  const pushGate = (id, status, detail) => gates.push({ id, status, detail })

  // 1. Operator pause kill-switch.
  if (paused) {
    pushGate('operator-pause', 'hold', 'OMNIMUX_AUTO_ROLLOUT_PAUSED is enabled')
  } else {
    pushGate('operator-pause', 'pass', 'not paused')
  }

  // 2. Manifest v2 shape, v1 parity, Ed25519 signature, and 3-platform artifact HEAD sizes.
  const shapeError = validateManifestShape(liveManifest, channel)
  const version = shapeError ? null : liveManifest.version
  const currentPercentage = shapeError ? null : liveManifest.rollout.percentage
  const integrityProblems = []
  if (shapeError) integrityProblems.push(shapeError)
  if (!shapeError && liveV1?.version !== liveManifest.version) {
    integrityProblems.push(`v1 version mismatch (${String(liveV1?.version)} != ${liveManifest.version})`)
  }
  if (!shapeError && liveV1?.channel !== channel) {
    integrityProblems.push(`v1 channel mismatch (${String(liveV1?.channel)} != ${channel})`)
  }
  if (!signatureCheck?.ok) {
    integrityProblems.push(`signature check failed: ${String(signatureCheck?.reason ?? 'missing')}`)
  }
  if (!artifactsCheck?.ok) {
    integrityProblems.push(`artifact check failed: ${String(artifactsCheck?.reason ?? 'missing')}`)
  }
  if (integrityProblems.length > 0) {
    pushGate('manifest-integrity', 'block', integrityProblems.join('; '))
  } else {
    pushGate('manifest-integrity', 'pass', `v${version} verified (v1+v2+sig+3 artifacts)`)
  }

  // 3. Rollout stage check (100% -> immediate noop; 0% -> parked hold).
  let nextPercentage = currentPercentage
  let requiredHours = 0
  if (currentPercentage === 100 && integrityProblems.length === 0) {
    pushGate('rollout-stage', 'pass', 'already at 100%')
    return {
      decision: 'noop',
      reason: 'already-at-100',
      channel,
      version,
      currentPercentage,
      nextPercentage: 100,
      requiredHours: 0,
      elapsedHours: null,
      stageEnteredAt: liveManifest.rollout?.stageUpdatedAt ?? liveManifest.publishedAt ?? null,
      localHour: getLocalHour(nowDate, timeZone),
      timeZone,
      evaluatedAt: nowDate.toISOString(),
      gates,
    }
  }
  if (currentPercentage !== null) {
    const step = nextRolloutStep(currentPercentage, { soak10To30Hours, soak30To100Hours })
    nextPercentage = step.nextPercentage
    requiredHours = step.requiredHours
    if (step.parked) {
      pushGate('rollout-stage', 'hold', 'rollout is parked at 0%')
    } else if (step.done) {
      pushGate('rollout-stage', 'pass', 'already at 100%')
    } else {
      pushGate('rollout-stage', 'pass', `${String(currentPercentage)}% -> ${String(nextPercentage)}% (requires ${String(requiredHours)}h soak)`)
    }
  } else {
    pushGate('rollout-stage', 'block', 'rollout stage unavailable due to invalid manifest')
  }

  // 4. Stop-bleed persistent halt marker.
  if (rolloutState?.error) {
    pushGate('stop-bleed-halt', 'block', `rollout-state unreadable: ${rolloutState.error}`)
  } else if (rolloutState?.halted === true) {
    const rollbackDetail = rolloutState.rolledBackFrom && rolloutState.rolledBackTo
      ? ` (${rolloutState.rolledBackFrom} -> ${rolloutState.rolledBackTo})`
      : ''
    const reasonDetail = rolloutState.reason ? `: ${rolloutState.reason}` : ''
    pushGate('stop-bleed-halt', 'block', `halted by stop-bleed${rollbackDetail}${reasonDetail}`)
  } else {
    pushGate('stop-bleed-halt', 'pass', rolloutState?.absent ? 'no halt state file (clear)' : 'halted=false')
  }

  // 5. Open release-blocker GitHub issues.
  if (openBlockerIssues?.error) {
    pushGate('release-blocker-issues', 'block', `could not query release-blocker issues: ${openBlockerIssues.error}`)
  } else {
    const blockers = Array.isArray(openBlockerIssues?.issues) ? openBlockerIssues.issues : []
    if (blockers.length > 0) {
      const refs = blockers.slice(0, 5).map(item => `#${String(item.number)}`).join(', ')
      pushGate('release-blocker-issues', 'block', `${String(blockers.length)} open release-blocker issue(s): ${refs}`)
    } else {
      pushGate('release-blocker-issues', 'pass', '0 open release-blocker issues')
    }
  }

  // 6. Authoritative packaged smoke run.
  if (!smokeCheck?.ok) {
    const runRef = smokeCheck?.run?.id ? ` (run ${String(smokeCheck.run.id)} on ${String(smokeCheck.run.headBranch)})` : ''
    pushGate('packaged-smoke', 'block', `${String(smokeCheck?.reason ?? 'smoke-failed')}${runRef}`)
  } else {
    pushGate('packaged-smoke', 'pass', `passed on ${String(smokeCheck.source)} (run ${String(smokeCheck.run?.id ?? 'unknown')})`)
  }

  // 7. Soak duration from `rollout.stageUpdatedAt` (falling back to `publishedAt`).
  const stageEnteredAt = shapeError
    ? null
    : (liveManifest.rollout?.stageUpdatedAt ?? liveManifest.publishedAt ?? null)
  let elapsedHours = null
  if (!stageEnteredAt) {
    pushGate('soak-duration', 'block', 'missing stageUpdatedAt and publishedAt')
  } else {
    const enteredMs = Date.parse(stageEnteredAt)
    if (!Number.isFinite(enteredMs) || !Number.isFinite(nowMs)) {
      pushGate('soak-duration', 'block', `invalid stage timestamp: ${String(stageEnteredAt)}`)
    } else {
      elapsedHours = Math.max(0, (nowMs - enteredMs) / 3_600_000)
      if (requiredHours > 0 && elapsedHours < requiredHours) {
        const remaining = (requiredHours - elapsedHours).toFixed(1)
        pushGate('soak-duration', 'hold', `soaked ${elapsedHours.toFixed(1)}h / ${String(requiredHours)}h (${remaining}h remaining)`)
      } else {
        pushGate('soak-duration', 'pass', `soaked ${elapsedHours.toFixed(1)}h / ${String(requiredHours)}h`)
      }
    }
  }

  // 8. Daytime business window (`09:00-22:00 Asia/Shanghai`).
  const localHour = getLocalHour(nowDate, timeZone)
  if (!isWithinBusinessWindow(localHour, windowStartHour, windowEndHour)) {
    pushGate('business-window', 'hold', `local hour ${String(localHour).padStart(2, '0')}:xx ${timeZone} outside ${String(windowStartHour).padStart(2, '0')}:00-${String(windowEndHour).padStart(2, '0')}:00`)
  } else {
    pushGate('business-window', 'pass', `local hour ${String(localHour).padStart(2, '0')}:xx ${timeZone} within ${String(windowStartHour).padStart(2, '0')}:00-${String(windowEndHour).padStart(2, '0')}:00`)
  }

  // Final decision priority: blocked > hold > promote.
  const firstBlock = gates.find(gate => gate.status === 'block')
  const firstHold = gates.find(gate => gate.status === 'hold')
  let decision = 'promote'
  let reason = `ready-to-promote-${String(currentPercentage)}-to-${String(nextPercentage)}`
  if (firstBlock) {
    decision = 'blocked'
    reason = firstBlock.id
  } else if (firstHold) {
    decision = 'hold'
    reason = firstHold.id
  }

  return {
    decision,
    reason,
    channel,
    version,
    currentPercentage,
    nextPercentage,
    requiredHours,
    elapsedHours: elapsedHours === null ? null : Math.round(elapsedHours * 100) / 100,
    stageEnteredAt,
    localHour,
    timeZone,
    evaluatedAt: nowDate.toISOString(),
    gates,
  }
}

export function formatStepSummaryMarkdown(result, { dryRun = false } = {}) {
  const modeLabel = dryRun ? ' (dry-run)' : ''
  const lines = [
    `## Auto-Rollout Evaluation${modeLabel}`,
    '',
    `- Decision: **${result.decision}** (\`${result.reason}\`)`,
    `- Channel: \`${result.channel}\``,
    `- Version: \`${result.version ?? 'unknown'}\``,
    `- Rollout: \`${String(result.currentPercentage ?? '?')}%\` -> \`${String(result.nextPercentage ?? '?')}%\``,
    `- Window: hour \`${String(result.localHour).padStart(2, '0')}\` (${result.timeZone})`,
    `- Stage entered: \`${result.stageEnteredAt ?? 'unknown'}\``,
    '',
    '| Gate | Status | Detail |',
    '| --- | --- | --- |',
  ]
  for (const gate of result.gates) {
    const icon = gate.status === 'pass' ? 'PASS' : gate.status === 'hold' ? 'HOLD' : 'BLOCK'
    lines.push(`| \`${gate.id}\` | ${icon} | ${gate.detail} |`)
  }
  if (result.decision === 'blocked') {
    lines.push('')
    lines.push('### Operator Actions')
    if (result.gates.some(gate => gate.id === 'packaged-smoke' && gate.status === 'block') && result.version) {
      lines.push(`- Trigger an authoritative smoke check for this release: \`gh workflow run desktop-packaged-smoke.yml --ref release/v${result.version}\``)
    }
    if (result.gates.some(gate => gate.id === 'stop-bleed-halt' && gate.status === 'block')) {
      lines.push('- A prior `stop-bleed` rollback locked automatic rollout. Publish a strictly higher forward-fix version via `r2-publish.yml` to reset the lock.')
    }
    if (result.gates.some(gate => gate.id === 'release-blocker-issues' && gate.status === 'block')) {
      lines.push('- Resolve or remove the `release-blocker` label from the open issue(s) above once cleared.')
    }
    lines.push('- To pause automatic rollout manually at any time, set repository variable `OMNIMUX_AUTO_ROLLOUT_PAUSED=true`.')
  }
  return `${lines.join('\n')}\n`
}

async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = 20_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function fetchLiveState({ baseUrl, channel, publicKey, requireSignature, fetchImpl = fetch }) {
  const origin = baseUrl.replace(/\/+$/u, '')
  const bust = String(Date.now())
  const headers = { 'cache-control': 'no-cache', pragma: 'no-cache' }

  const [v2Res, sigRes, v1Res, stateRes] = await Promise.all([
    fetchWithTimeout(fetchImpl, `${origin}/api/desktop/v2/${channel}.json?verify=${bust}`, { headers }),
    fetchWithTimeout(fetchImpl, `${origin}/api/desktop/v2/${channel}.json.sig?verify=${bust}`, { headers }),
    fetchWithTimeout(fetchImpl, `${origin}/api/desktop/version-${channel}.json?verify=${bust}`, { headers }),
    fetchWithTimeout(fetchImpl, `${origin}/${rolloutStateKey(channel)}?verify=${bust}`, { headers }),
  ])

  let liveManifest = null
  let rawV2 = null
  if (v2Res.ok) {
    rawV2 = Buffer.from(await v2Res.arrayBuffer())
    try {
      liveManifest = JSON.parse(rawV2.toString('utf8'))
    } catch {
      liveManifest = null
    }
  }

  let liveV1 = null
  if (v1Res.ok) {
    try {
      liveV1 = await v1Res.json()
    } catch {
      liveV1 = null
    }
  }

  let signatureCheck
  if (!rawV2) {
    signatureCheck = { ok: false, reason: `v2 manifest HTTP ${String(v2Res.status)}` }
  } else if (publicKey) {
    if (!sigRes.ok) {
      signatureCheck = { ok: false, reason: `signature HTTP ${String(sigRes.status)}` }
    } else {
      try {
        const envelope = parseSignatureEnvelope(JSON.parse(await sigRes.text()))
        const keyMap = { [envelope.keyId]: publicKey }
        const verdict = verifyManifestBytes(rawV2, envelope, keyMap)
        signatureCheck = verdict.ok ? { ok: true, reason: 'verified' } : { ok: false, reason: verdict.reason }
      } catch (error) {
        signatureCheck = { ok: false, reason: error instanceof Error ? error.message : String(error) }
      }
    }
  } else if (requireSignature) {
    signatureCheck = { ok: false, reason: 'OMNIMUX_UPDATE_PUBLIC_KEY is required' }
  } else {
    signatureCheck = { ok: true, reason: 'signature-not-required' }
  }

  let artifactsCheck
  if (!liveManifest?.artifacts || typeof liveManifest.version !== 'string') {
    artifactsCheck = { ok: false, reason: 'manifest artifacts or version missing' }
  } else {
    const expectedUrlPrefix = `${origin}/releases/v${liveManifest.version}/`
    const problems = []
    for (const target of REQUIRED_ARTIFACT_TARGETS) {
      const entry = liveManifest.artifacts[target]
      if (!entry || typeof entry.url !== 'string' || !Number.isSafeInteger(entry.size) || entry.size <= 0) {
        problems.push(`${target}: missing entry`)
        continue
      }
      if (!entry.url.startsWith(expectedUrlPrefix)) {
        problems.push(`${target}: unexpected url prefix (${entry.url})`)
        continue
      }
      if (typeof entry.sha256 !== 'string' || !SHA256_HEX_RE.test(entry.sha256)) {
        problems.push(`${target}: invalid sha256`)
        continue
      }
      try {
        const headRes = await fetchWithTimeout(fetchImpl, entry.url, { method: 'HEAD' })
        if (!headRes.ok) {
          problems.push(`${target}: HTTP ${String(headRes.status)}`)
          continue
        }
        const lengthHeader = headRes.headers.get('content-length')
        const remoteSize = lengthHeader === null ? NaN : Number(lengthHeader)
        if (!Number.isFinite(remoteSize) || remoteSize !== entry.size) {
          problems.push(`${target}: size ${String(lengthHeader)} != ${String(entry.size)}`)
        }
      } catch (error) {
        problems.push(`${target}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    artifactsCheck = problems.length === 0
      ? { ok: true, reason: 'all 3 artifacts reachable with matching sizes' }
      : { ok: false, reason: problems.join(', ') }
  }

  let rolloutState
  if (stateRes.status === 404) {
    rolloutState = { ok: true, halted: false, absent: true }
  } else if (!stateRes.ok) {
    rolloutState = { error: `HTTP ${String(stateRes.status)}` }
  } else {
    try {
      const parsed = await stateRes.json()
      if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1 || typeof parsed.halted !== 'boolean') {
        rolloutState = { error: 'invalid rollout-state payload' }
      } else if (parsed.channel !== channel) {
        rolloutState = { error: `rollout-state channel mismatch (${String(parsed.channel)} != ${channel})` }
      } else {
        rolloutState = { ok: true, ...parsed }
      }
    } catch (error) {
      rolloutState = { error: error instanceof Error ? error.message : String(error) }
    }
  }

  return { liveManifest, liveV1, signatureCheck, artifactsCheck, rolloutState }
}

function hasNextLink(linkHeader) {
  return typeof linkHeader === 'string' && /;\s*rel="?next"?(?:\s*,|\s*$)/iu.test(linkHeader)
}

async function fetchGithubSignals({ apiBaseUrl, repo, version, token, now, smokeWorkflow = DEFAULT_SMOKE_WORKFLOW, fetchImpl = fetch }) {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'omnimux-r2-auto-rollout',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }

  let openBlockerIssues
  try {
    const collected = []
    let errorMessage = null
    for (let page = 1; page <= MAX_BLOCKER_PAGES; page += 1) {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${apiBaseUrl}/repos/${repo}/issues?state=open&labels=release-blocker&per_page=100&page=${String(page)}`,
        { headers },
      )
      if (!res.ok) {
        errorMessage = `HTTP ${String(res.status)}`
        break
      }
      const data = await res.json()
      if (!Array.isArray(data)) {
        errorMessage = 'issues response is not an array'
        break
      }
      for (const item of data) {
        if (item && !item.pull_request) {
          collected.push({ number: item.number, title: item.title, htmlUrl: item.html_url })
        }
      }
      if (!hasNextLink(res.headers.get('link'))) break
      if (page === MAX_BLOCKER_PAGES) {
        errorMessage = `release-blocker query exceeded ${String(MAX_BLOCKER_PAGES)} pages`
      }
    }
    openBlockerIssues = errorMessage ? { error: errorMessage } : { issues: collected }
  } catch (error) {
    openBlockerIssues = { error: error instanceof Error ? error.message : String(error) }
  }

  let releaseCommitSha = null
  let tagLookupError = null
  if (version) {
    try {
      const refRes = await fetchWithTimeout(fetchImpl, `${apiBaseUrl}/repos/${repo}/git/ref/tags/v${version}`, { headers })
      if (refRes.status === 404) {
        releaseCommitSha = null
      } else if (!refRes.ok) {
        tagLookupError = `tag-ref-http-${String(refRes.status)}`
      } else {
        const refData = await refRes.json()
        if (refData?.object?.type === 'commit' && typeof refData.object.sha === 'string') {
          releaseCommitSha = refData.object.sha
        } else if (refData?.object?.type === 'tag' && typeof refData.object.sha === 'string') {
          const tagRes = await fetchWithTimeout(fetchImpl, `${apiBaseUrl}/repos/${repo}/git/tags/${refData.object.sha}`, { headers })
          if (!tagRes.ok) {
            tagLookupError = `tag-object-http-${String(tagRes.status)}`
          } else {
            const tagData = await tagRes.json()
            if (typeof tagData?.object?.sha === 'string') {
              releaseCommitSha = tagData.object.sha
            } else {
              tagLookupError = 'tag-object-missing-sha'
            }
          }
        } else {
          tagLookupError = 'tag-ref-invalid-payload'
        }
      }
    } catch (error) {
      tagLookupError = `tag-lookup-error: ${error instanceof Error ? error.message : String(error)}`
    }
  }

  let smokeCheck
  if (!version) {
    smokeCheck = { ok: false, source: 'none', reason: 'version-unavailable', run: null }
  } else if (tagLookupError) {
    smokeCheck = { ok: false, source: 'none', reason: tagLookupError, run: null }
  } else {
    const workflowRunsBase = `${apiBaseUrl}/repos/${repo}/actions/workflows/${encodeURIComponent(smokeWorkflow)}/runs`
    const queryUrls = [
      `${workflowRunsBase}?branch=${encodeURIComponent(`release/v${version}`)}&exclude_pull_requests=true&per_page=30`,
      `${workflowRunsBase}?branch=main&exclude_pull_requests=true&per_page=30`,
    ]
    if (releaseCommitSha) {
      queryUrls.push(`${workflowRunsBase}?head_sha=${encodeURIComponent(releaseCommitSha)}&exclude_pull_requests=true&per_page=30`)
    }
    try {
      const responses = await Promise.all(queryUrls.map(url => fetchWithTimeout(fetchImpl, url, { headers })))
      const failed = responses.find(res => !res.ok)
      if (failed) {
        smokeCheck = { ok: false, source: 'none', reason: `smoke-api-http-${String(failed.status)}`, run: null }
      } else {
        const payloads = await Promise.all(responses.map(res => res.json()))
        const deduped = new Map()
        let invalidPayload = false
        for (const payload of payloads) {
          if (!Array.isArray(payload?.workflow_runs)) {
            invalidPayload = true
            break
          }
          for (const run of payload.workflow_runs) {
            if (!run || typeof run !== 'object') continue
            const key = run.id ?? `${String(run.head_branch)}:${String(run.head_sha)}:${String(run.updated_at)}`
            if (!deduped.has(key)) deduped.set(key, run)
          }
        }
        smokeCheck = invalidPayload
          ? { ok: false, source: 'none', reason: 'smoke-runs-invalid', run: null }
          : selectAuthoritativeSmokeRun({
              version,
              releaseCommitSha,
              runs: Array.from(deduped.values()),
              now,
            })
      }
    } catch (error) {
      smokeCheck = {
        ok: false,
        source: 'none',
        reason: `smoke-api-error: ${error instanceof Error ? error.message : String(error)}`,
        run: null,
      }
    }
  }

  return { openBlockerIssues, smokeCheck, releaseCommitSha }
}

function parseCliArgs(argv) {
  const args = {
    channel: 'stable',
    dryRun: false,
    json: false,
    requireSignature: false,
    soak10To30Hours: 12,
    soak30To100Hours: 12,
    windowStartHour: 9,
    windowEndHour: 22,
    timeZone: DEFAULT_TIMEZONE,
    repo: process.env.GITHUB_REPOSITORY || DEFAULT_REPO,
    baseUrl: (process.env.OMNIMUX_DIST_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/u, ''),
  }
  const readValue = (index, flag) => {
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) throw new Error(`${flag} requires a value`)
    return next
  }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--channel') { args.channel = readValue(i, token); i += 1 }
    else if (token === '--dry-run') { args.dryRun = true }
    else if (token === '--json') { args.json = true }
    else if (token === '--require-signature') { args.requireSignature = true }
    else if (token === '--soak-10-to-30-hours') { args.soak10To30Hours = parseNonNegativeNumber(readValue(i, token), token, 12); i += 1 }
    else if (token === '--soak-30-to-100-hours') { args.soak30To100Hours = parseNonNegativeNumber(readValue(i, token), token, 12); i += 1 }
    else if (token === '--window-start-hour') { args.windowStartHour = parseHour(readValue(i, token), token, 9); i += 1 }
    else if (token === '--window-end-hour') { args.windowEndHour = parseHour(readValue(i, token), token, 22); i += 1 }
    else if (token === '--timezone') { args.timeZone = readValue(i, token); i += 1 }
    else if (token === '--repo') { args.repo = readValue(i, token); i += 1 }
    else if (token === '--base-url') { args.baseUrl = readValue(i, token).replace(/\/+$/u, ''); i += 1 }
    else if (token === '--now') { args.now = readValue(i, token); i += 1 }
    else throw new Error(`unknown argument: ${token}`)
  }
  if (args.channel !== 'stable' && args.channel !== 'beta') {
    throw new Error(`invalid --channel ${JSON.stringify(args.channel)}; expected stable or beta`)
  }
  return args
}

function writeGithubOutput(filePath, outputs) {
  const lines = []
  for (const [key, rawValue] of Object.entries(outputs)) {
    const value = String(rawValue ?? '')
    if (value.includes('\n') || value.includes('\r')) {
      const delimiter = `EOF_${randomUUID().replace(/-/gu, '')}`
      lines.push(`${key}<<${delimiter}\n${value}\n${delimiter}`)
    } else {
      lines.push(`${key}=${value}`)
    }
  }
  appendFileSync(filePath, `${lines.join('\n')}\n`, 'utf8')
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2))
  const dryRun = args.dryRun || parseBool(process.env.AUTO_ROLLOUT_DRY_RUN, false)
  const paused = parseBool(process.env.OMNIMUX_AUTO_ROLLOUT_PAUSED, false)
  const apiBaseUrl = resolveGithubApiBaseUrl()
  const now = args.now ? new Date(args.now) : new Date()
  if (Number.isNaN(now.getTime())) throw new Error(`invalid --now value: ${String(args.now)}`)

  const live = await fetchLiveState({
    baseUrl: args.baseUrl,
    channel: args.channel,
    publicKey: process.env.OMNIMUX_UPDATE_PUBLIC_KEY,
    requireSignature: args.requireSignature,
  })
  const gh = await fetchGithubSignals({
    apiBaseUrl,
    repo: args.repo,
    version: live.liveManifest?.version ?? null,
    token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '',
    now,
  })

  const result = evaluateAutoRollout({
    now,
    channel: args.channel,
    liveManifest: live.liveManifest,
    liveV1: live.liveV1,
    signatureCheck: live.signatureCheck,
    artifactsCheck: live.artifactsCheck,
    rolloutState: live.rolloutState,
    openBlockerIssues: gh.openBlockerIssues,
    smokeCheck: gh.smokeCheck,
    paused,
    config: {
      soak10To30Hours: args.soak10To30Hours,
      soak30To100Hours: args.soak30To100Hours,
      windowStartHour: args.windowStartHour,
      windowEndHour: args.windowEndHour,
      timeZone: args.timeZone,
    },
  })

  const outputPath = process.env.GITHUB_OUTPUT
  if (outputPath) {
    writeGithubOutput(outputPath, {
      decision: result.decision,
      reason: result.reason,
      channel: result.channel,
      version: result.version ?? '',
      current_percentage: result.currentPercentage ?? '',
      next_percentage: result.nextPercentage ?? '',
    })
  }
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (summaryPath) {
    appendFileSync(summaryPath, formatStepSummaryMarkdown(result, { dryRun }), 'utf8')
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...result, dryRun }, null, 2)}\n`)
  } else {
    process.stdout.write(`auto-rollout${dryRun ? ' (dry-run)' : ''} ${result.channel} v${result.version ?? '?'}: decision=${result.decision} reason=${result.reason} (${String(result.currentPercentage ?? '?')}% -> ${String(result.nextPercentage ?? '?')}%)\n`)
  }
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  main().catch(error => {
    process.stderr.write(`r2-auto-rollout: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
