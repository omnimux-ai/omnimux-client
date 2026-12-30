#!/usr/bin/env node
/**
 * Agent-first local desktop release control plane & immutable candidate ledger.
 *
 * Unifies version checks, plugin tier alignment, zero-sudo loopback qualification,
 * decoupled `beta -> stable` promotion planning, monotonic rollout planning,
 * audited emergency `stop-bleed` rollback planning, and hash-bound execution
 * approval behind a single deterministic `--json` CLI state machine.
 *
 * Security & operational invariants:
 *   - Candidate records are immutable once registered: re-registering the same
 *     version with identical SHA-256s is idempotent; different bytes fail loudly.
 *   - Ledger writes use atomic temp-file + rename and never store secrets/tokens.
 *   - Default canary rollout is 10% on `stable` and 100% on `beta`.
 *   - Promoting to `stable` requires a prior `beta` promotion in the ledger or
 *     an explicit `--allow-direct-stable-reason` (>= 10 chars).
 *   - `execute-plan` requires `--confirm-human-approval <approvalHash>` matching
 *     the recomputed canonical hash of the plan file.
 *
 * Usage:
 *   node scripts/release-ctl.mjs <command> [options] [--json]
 *
 * Commands:
 *   status | preflight | register | qualify | plan-promote | plan-rollout | plan-stop-bleed | execute-plan
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildManifestV2, parseReleaseNotesInput } from './build-release-metadata.mjs'
import { verifyPluginTierAlignment } from './plugin-tiers.mjs'
import { planRolloutUpdate, planStopBleedRollback } from './r2-dist-sync.mjs'
import { runReleaseLoopbackDrill } from './release-loopback-drill.mjs'
import { parseSignatureEnvelope, signManifestBytes } from './sign-release-manifest.mjs'
import {
  assertChannelVersionCompatible,
  assertRemoteVersionAdvances,
  channelForVersion,
  fetchLiveManifest,
  parseRolloutPercentage,
  parseVersion,
} from './verify-version-advance.mjs'

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = resolve(APP_ROOT, '..')
const DEFAULT_BASE_URL = 'https://dl.omnimux.ai'
const DEFAULT_LEDGER_DIR = join(APP_ROOT, '.build', 'release-ledger')

const PLATFORM_FILES = Object.freeze({
  'darwin-arm64': version => `OmniMux-${version}-arm64.dmg`,
  'darwin-x64': version => `OmniMux-${version}-x64.dmg`,
  'win32-x64': version => `OmniMux-${version}-x64-Setup.exe`,
})

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, canonicalize(value[key])]),
    )
  }
  return value
}

export function computeApprovalHash(planPayload) {
  const { approvalHash: _ignored, approvalSummaryZh: _summary, executeCommand: _cmd, ...material } = planPayload
  return createHash('sha256').update(JSON.stringify(canonicalize(material))).digest('hex').slice(0, 16)
}

function atomicWriteBytes(filePath, bytes) {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp.${String(process.pid)}.${randomUUID()}`
  writeFileSync(tmpPath, bytes)
  renameSync(tmpPath, filePath)
}

function atomicWriteJson(filePath, data) {
  atomicWriteBytes(filePath, Buffer.from(`${JSON.stringify(data, null, 2)}\n`, 'utf8'))
}

function readJsonIfExists(filePath) {
  if (!existsSync(filePath)) return null
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function appendAudit(ledgerDir, event) {
  const auditPath = join(ledgerDir, 'audit', 'events.jsonl')
  mkdirSync(dirname(auditPath), { recursive: true })
  const record = {
    at: new Date().toISOString(),
    ...event,
  }
  appendFileSync(auditPath, `${JSON.stringify(record)}\n`, 'utf8')
  return auditPath
}

function resolveLedgerDir(explicitDir) {
  return resolve(explicitDir ?? process.env.OMNIMUX_RELEASE_LEDGER_DIR ?? DEFAULT_LEDGER_DIR)
}

function candidateRecordPath(ledgerDir, version) {
  return join(ledgerDir, 'candidates', version, 'record.json')
}

function channelSnapshotDir(ledgerDir, channel, version) {
  return join(ledgerDir, 'channels', channel, 'snapshots', version)
}

function readGitFacts(repoRoot = REPO_ROOT) {
  const run = args => spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', timeout: 10_000 })
  const head = run(['rev-parse', 'HEAD'])
  const branch = run(['branch', '--show-current'])
  const status = run(['status', '--porcelain', '--untracked-files=no'])
  return {
    head: head.status === 0 ? head.stdout.trim() : null,
    branch: branch.status === 0 ? branch.stdout.trim() : null,
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function safeTimestampSlug() {
  return new Date().toISOString().replace(/[:.]/gu, '-')
}

function readWorkspaceVersions(repoRoot = REPO_ROOT) {
  const appPkg = readJsonIfExists(join(repoRoot, 'app', 'package.json'))
  const nextPkg = readJsonIfExists(join(repoRoot, 'app', 'dsh-desktop-next', 'package.json'))
  const dshMeta = readJsonIfExists(join(repoRoot, 'dsh-version.json'))
  const tiersMeta = readJsonIfExists(join(repoRoot, 'app', 'config', 'plugin-tiers.json'))
  const tierCounts = tiersMeta?.tiers
    ? Object.fromEntries(Object.entries(tiersMeta.tiers).map(([key, list]) => [key, Array.isArray(list) ? list.length : 0]))
    : null
  return {
    appPackageVersion: appPkg?.version ?? null,
    desktopVersion: nextPkg?.version ?? null,
    versionsMatch: appPkg?.version !== undefined && appPkg?.version === nextPkg?.version,
    dshRuntimeVersion: dshMeta?.dsh?.runtimePackageVersion ?? null,
    tierCounts,
  }
}

function listCandidates(ledgerDir) {
  const dir = join(ledgerDir, 'candidates')
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const rec = readJsonIfExists(join(dir, entry.name, 'record.json'))
    if (rec) out.push(rec)
  }
  return out.sort((a, b) => String(a.version).localeCompare(String(b.version)))
}

function computeNextLegalActions({ versions, candidates }) {
  const actions = []
  if (!versions.versionsMatch) {
    actions.push({
      action: 'fix-version-sync',
      command: 'node app/scripts/verify-version.mjs',
      reason: `app/package.json (${String(versions.appPackageVersion)}) != app/dsh-desktop-next/package.json (${String(versions.desktopVersion)})`,
    })
    return actions
  }
  const current = versions.desktopVersion
  const record = candidates.find(item => item.version === current)
  if (!record) {
    actions.push({
      action: 'preflight',
      command: `corepack pnpm release:ctl preflight --version ${current} --channel beta --json`,
      reason: `Candidate ${current} is not registered yet; verify local release guards first.`,
    })
    actions.push({
      action: 'register',
      command: `corepack pnpm release:ctl register --version ${current} --dir <signed-artifacts-dir> --json`,
      reason: 'Register signed arm64/x64 DMG and Windows Setup EXE hashes in the immutable ledger.',
    })
    return actions
  }
  if (!record.qualification?.passed) {
    actions.push({
      action: 'qualify',
      command: `corepack pnpm release:ctl qualify --version ${current} --json`,
      reason: `Candidate ${current} must pass preflight and zero-sudo loopback drill before promotion.`,
    })
    return actions
  }
  const betaPromo = (record.promotions ?? []).find(p => p.channel === 'beta')
  const stablePromos = (record.promotions ?? []).filter(p => p.channel === 'stable')
  if (!betaPromo) {
    actions.push({
      action: 'plan-promote-beta',
      command: `corepack pnpm release:ctl plan-promote --version ${current} --channel beta --json`,
      reason: 'Promote qualified candidate to beta before promoting the exact same bytes to stable.',
    })
    return actions
  }
  if (stablePromos.length === 0) {
    actions.push({
      action: 'plan-promote-stable-canary',
      command: `corepack pnpm release:ctl plan-promote --version ${current} --channel stable --rollout-percentage 10 --json`,
      reason: 'Beta promotion recorded; promote the same candidate to stable at 10% canary rollout.',
    })
    return actions
  }
  const latestStable = stablePromos[stablePromos.length - 1]
  if ((latestStable.rolloutPercentage ?? 0) < 100) {
    const nextPct = latestStable.rolloutPercentage < 30 ? 30 : 100
    actions.push({
      action: 'plan-rollout',
      command: `corepack pnpm release:ctl plan-rollout --version ${current} --channel stable --rollout-percentage ${String(nextPct)} --json`,
      reason: `Stable rollout is at ${String(latestStable.rolloutPercentage)}%; step forward monotonically to ${String(nextPct)}%.`,
    })
  } else {
    actions.push({
      action: 'stable-complete',
      command: 'corepack pnpm release:drill --json',
      reason: `Candidate ${current} is at 100% stable rollout.`,
    })
  }
  return actions
}

export function getStatus({ ledgerDir, repoRoot = REPO_ROOT } = {}) {
  const resolvedLedger = resolveLedgerDir(ledgerDir)
  const versions = readWorkspaceVersions(repoRoot)
  const git = readGitFacts(repoRoot)
  const candidates = listCandidates(resolvedLedger)
  const nextLegalActions = computeNextLegalActions({ versions, candidates })
  return {
    ok: versions.versionsMatch,
    ledgerDir: resolvedLedger,
    versions,
    git,
    candidates: candidates.map(c => ({
      version: c.version,
      registeredAt: c.registeredAt,
      partial: Boolean(c.partial),
      qualificationPassed: Boolean(c.qualification?.passed),
      qualificationSynthetic: Boolean(c.qualification?.synthetic),
      promotions: c.promotions ?? [],
    })),
    nextLegalActions,
  }
}

function runCheck(id, fn, remediation) {
  const t0 = Date.now()
  try {
    const detail = fn()
    return { id, ok: true, durationMs: Date.now() - t0, detail }
  } catch (error) {
    return {
      id,
      ok: false,
      durationMs: Date.now() - t0,
      error: error instanceof Error ? error.message : String(error),
      remediation,
    }
  }
}

function execNodeScript(cwd, args) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', timeout: 60_000 })
  if (res.error) throw res.error
  if (res.status !== 0) {
    const output = `${res.stdout}\n${res.stderr}`.trim()
    throw new Error(output || `${args.join(' ')} exited with ${String(res.status)}`)
  }
  return res.stdout.trim()
}

export function runPreflight({ version, channel, repoRoot = REPO_ROOT } = {}) {
  const versions = readWorkspaceVersions(repoRoot)
  const targetVersion = (version ?? versions.desktopVersion ?? '').replace(/^v/, '')
  const targetChannel = channel ?? channelForVersion(targetVersion)

  const checks = [
    runCheck(
      'version-sync',
      () => execNodeScript(join(repoRoot, 'app'), ['scripts/verify-version.mjs']),
      'Align app/package.json and app/dsh-desktop-next/package.json versions.',
    ),
    runCheck(
      'plugin-tiers',
      () => {
        const report = verifyPluginTierAlignment({ repoRoot })
        if (!report.ok) throw new Error(report.problems.join('; '))
        return `OK (${report.tiers.preview.length} preview, ${report.tiers.beta.length} beta, ${report.tiers.alpha.length} alpha, ${report.tiers.retired.length} retired)`
      },
      'Fix app/config/plugin-tiers.json alignment errors.',
    ),
    runCheck(
      'dsh-version',
      () => execNodeScript(repoRoot, ['scripts/dsh-version.mjs', '--check']),
      'Refresh dsh-version.json via `node scripts/dsh-version.mjs`.',
    ),
    runCheck(
      'bundle-lock',
      () => execNodeScript(repoRoot, ['scripts/bundle-lock.mjs', '--check']),
      'Remove retired root bundle.lock.json or fix desktop plugin link specs.',
    ),
    runCheck(
      'public-boundaries',
      () => execNodeScript(repoRoot, ['scripts/verify-public-boundaries.mjs']),
      'Remove private paths, internal endpoints, or restricted references.',
    ),
    runCheck(
      'channel-version',
      () => {
        const resolved = assertChannelVersionCompatible(targetVersion, targetChannel)
        return `${targetVersion} is admissible on channel ${resolved}`
      },
      `Use plain x.y.z for stable or x.y.z / x.y.z-${targetChannel}[.n] for ${targetChannel}.`,
    ),
  ]

  const failed = checks.filter(c => !c.ok)
  return {
    ok: failed.length === 0,
    version: targetVersion,
    channel: targetChannel,
    checks,
    remediation: failed.map(c => ({ id: c.id, action: c.remediation })),
  }
}

export function registerCandidate({
  version,
  dir,
  allowPartial = false,
  ledgerDir,
  repoRoot = REPO_ROOT,
} = {}) {
  if (!version) throw new Error('--version is required for register')
  if (!dir) throw new Error('--dir is required for register')
  const normalizedVersion = version.replace(/^v/, '')
  parseVersion(normalizedVersion)
  const resolvedDir = resolve(dir)
  if (!existsSync(resolvedDir)) throw new Error(`artifact directory does not exist: ${resolvedDir}`)
  const resolvedLedger = resolveLedgerDir(ledgerDir)

  const artifacts = {}
  const missing = []
  for (const [target, fileFor] of Object.entries(PLATFORM_FILES)) {
    const filename = fileFor(normalizedVersion)
    const fullPath = join(resolvedDir, filename)
    if (!existsSync(fullPath)) {
      missing.push(target)
      continue
    }
    const size = statSync(fullPath).size
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new Error(`artifact ${filename} must be non-empty`)
    }
    artifacts[target] = {
      filename,
      path: fullPath,
      size,
      sha256: sha256File(fullPath),
    }
  }
  if (Object.keys(artifacts).length === 0) {
    throw new Error(`no matching installers found for ${normalizedVersion} in ${resolvedDir}`)
  }
  if (missing.length > 0 && !allowPartial) {
    throw new Error(`missing required platform installers (${missing.join(', ')}); pass --allow-partial only for local rehearsals`)
  }

  const recordPath = candidateRecordPath(resolvedLedger, normalizedVersion)
  const existing = readJsonIfExists(recordPath)
  if (existing) {
    const existingKeys = Object.keys(existing.artifacts ?? {}).sort()
    const newKeys = Object.keys(artifacts).sort()
    const sameKeys = JSON.stringify(existingKeys) === JSON.stringify(newKeys)
    const sameHashes = sameKeys && newKeys.every(
      key => existing.artifacts[key]?.sha256 === artifacts[key]?.sha256 && existing.artifacts[key]?.size === artifacts[key]?.size,
    )
    if (sameHashes) {
      return { ok: true, idempotent: true, recordPath, record: existing }
    }
    throw new Error(`immutable candidate conflict: version ${normalizedVersion} is already registered with different artifact hashes`)
  }

  const versions = readWorkspaceVersions(repoRoot)
  const git = readGitFacts(repoRoot)
  const record = {
    schemaVersion: 1,
    version: normalizedVersion,
    registeredAt: new Date().toISOString(),
    artifactsDir: resolvedDir,
    partial: missing.length > 0,
    artifacts,
    git,
    dshRuntimeVersion: versions.dshRuntimeVersion,
    pluginTiersSnapshot: readJsonIfExists(join(repoRoot, 'app', 'config', 'plugin-tiers.json'))?.tiers ?? null,
    qualification: null,
    promotions: [],
  }
  atomicWriteJson(recordPath, record)
  appendAudit(resolvedLedger, {
    event: 'candidate-registered',
    version: normalizedVersion,
    partial: record.partial,
    artifactHashes: Object.fromEntries(Object.entries(artifacts).map(([k, v]) => [k, v.sha256])),
  })
  return { ok: true, idempotent: false, recordPath, record }
}

export async function qualifyCandidate({
  version,
  synthetic = false,
  ledgerDir,
  repoRoot = REPO_ROOT,
} = {}) {
  if (!version) throw new Error('--version is required for qualify')
  const normalizedVersion = version.replace(/^v/, '')
  parseVersion(normalizedVersion)
  const resolvedLedger = resolveLedgerDir(ledgerDir)
  const recordPath = candidateRecordPath(resolvedLedger, normalizedVersion)
  const record = readJsonIfExists(recordPath)
  if (!record) {
    throw new Error(`candidate ${normalizedVersion} is not registered; run register first`)
  }

  const parsed = parseVersion(normalizedVersion)
  const betaPreflight = runPreflight({ version: normalizedVersion, channel: 'beta', repoRoot })
  const stablePreflight = parsed.prerelease.length === 0
    ? (() => {
      try {
        const resolved = assertChannelVersionCompatible(normalizedVersion, 'stable')
        return { ok: true, skipped: false, detail: `${normalizedVersion} is admissible on channel ${resolved}` }
      } catch (error) {
        return { ok: false, skipped: false, error: error instanceof Error ? error.message : String(error) }
      }
    })()
    : { ok: true, skipped: true, reason: 'prerelease version targets beta only' }

  const drill = await runReleaseLoopbackDrill(
    synthetic
      ? { version: parsed.prerelease.length === 0 ? normalizedVersion : undefined }
      : { dir: record.artifactsDir, version: normalizedVersion },
  )

  const passed = betaPreflight.ok && stablePreflight.ok && drill.ok
  const qualification = {
    passed,
    qualifiedAt: new Date().toISOString(),
    synthetic,
    preflight: { beta: betaPreflight, stable: stablePreflight },
    drill: {
      ok: drill.ok,
      candidateMode: drill.candidateMode,
      passedCount: drill.passedCount,
      failedCount: drill.failedCount,
      durationMs: drill.durationMs,
      scenarios: drill.scenarios,
    },
  }
  const updated = { ...record, qualification }
  atomicWriteJson(recordPath, updated)
  appendAudit(resolvedLedger, {
    event: 'candidate-qualified',
    version: normalizedVersion,
    passed,
    synthetic,
    drillPassedCount: drill.passedCount,
    drillFailedCount: drill.failedCount,
  })
  return { ok: passed, recordPath, qualification }
}

function executedApprovalMarkerPath(ledgerDir, approvalHash) {
  return join(ledgerDir, 'audit', 'executed', `${approvalHash}.json`)
}

function findExecutedApproval(ledgerDir, approvalHash) {
  const markerPath = executedApprovalMarkerPath(ledgerDir, approvalHash)
  const marker = readJsonIfExists(markerPath)
  if (marker) return marker
  const auditPath = join(ledgerDir, 'audit', 'events.jsonl')
  if (!existsSync(auditPath)) return null
  const lines = readFileSync(auditPath, 'utf8').split(/\r?\n/u)
  for (let idx = 0; idx < lines.length; idx += 1) {
    const trimmed = lines[idx].trim()
    if (!trimmed) continue
    let entry
    try {
      entry = JSON.parse(trimmed)
    } catch (cause) {
      throw new Error(`corrupted audit log entry in ${auditPath}:${String(idx + 1)}`, { cause })
    }
    if (entry.event === 'plan-executed' && entry.dryRun === false && entry.approvalHash === approvalHash) {
      return { status: 'executed', executedAt: entry.at }
    }
  }
  return null
}

function writeApprovalMarker(markerPath, payload) {
  atomicWriteJson(markerPath, payload)
}

export async function captureLiveChannelSnapshot({ ledgerDir, channel, baseUrl, liveManifest, fetchImpl = fetch }) {
  if (!liveManifest || !liveManifest.version) return null
  const origin = baseUrl.replace(/\/$/u, '')
  const bust = String(Date.now())
  const snapDir = channelSnapshotDir(ledgerDir, channel, liveManifest.version)
  const snapV2Path = join(snapDir, 'api', 'desktop', 'v2', `${channel}.json`)
  const snapSigPath = `${snapV2Path}.sig`
  const snapV1Path = join(snapDir, 'api', 'desktop', `version-${channel}.json`)
  const fetchRaw = async (urlPath) => {
    const res = await fetchImpl(`${origin}/${urlPath}?verify=${bust}`, {
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`snapshot GET ${origin}/${urlPath} failed: HTTP ${String(res.status)}`)
    return Buffer.from(await res.arrayBuffer())
  }
  const [rawV2, rawSig, rawV1] = await Promise.all([
    fetchRaw(`api/desktop/v2/${channel}.json`),
    fetchRaw(`api/desktop/v2/${channel}.json.sig`),
    fetchRaw(`api/desktop/version-${channel}.json`),
  ])
  if (rawV2) {
    let parsedV2
    try {
      parsedV2 = JSON.parse(rawV2.toString('utf8'))
    } catch (cause) {
      throw new Error(`snapshot v2 for ${channel} is invalid JSON`, { cause })
    }
    if (parsedV2?.schemaVersion !== 2 || parsedV2?.product !== 'omnimux'
      || parsedV2?.version !== liveManifest.version || parsedV2?.channel !== channel) {
      throw new Error(
        `snapshot version drift for ${channel}: expected ${liveManifest.version}, got ${String(parsedV2?.version)}/${String(parsedV2?.channel)}`,
      )
    }
    if (rawSig) {
      let parsedSig
      try {
        parsedSig = JSON.parse(rawSig.toString('utf8'))
      } catch (cause) {
        throw new Error(`snapshot signature for ${channel} is invalid JSON`, { cause })
      }
      parseSignatureEnvelope(parsedSig)
    }
  }
  if (rawV1) {
    let parsedV1
    try {
      parsedV1 = JSON.parse(rawV1.toString('utf8'))
    } catch (cause) {
      throw new Error(`snapshot v1 for ${channel} is invalid JSON`, { cause })
    }
    if (parsedV1?.version !== liveManifest.version || (parsedV1?.channel !== undefined && parsedV1.channel !== channel)) {
      throw new Error(
        `snapshot v1 version/channel drift for ${channel}: expected ${liveManifest.version}/${channel}, got ${String(parsedV1?.version)}/${String(parsedV1?.channel)}`,
      )
    }
  }
  if (rawV2) {
    atomicWriteBytes(snapV2Path, rawV2)
    if (rawSig) {
      atomicWriteBytes(snapSigPath, rawSig)
    } else {
      rmSync(snapSigPath, { force: true })
    }
  } else {
    rmSync(snapV2Path, { force: true })
    rmSync(snapSigPath, { force: true })
  }
  if (rawV1) {
    atomicWriteBytes(snapV1Path, rawV1)
  } else {
    rmSync(snapV1Path, { force: true })
  }
  if (!rawV2 && !rawV1) return null
  return snapDir
}

function assertRegisteredArtifactsIntact(record) {
  for (const [target, info] of Object.entries(record.artifacts ?? {})) {
    if (!info?.path || !existsSync(info.path)) {
      throw new Error(`registered artifact missing for ${target}: ${String(info?.path)}`)
    }
    const actualSize = statSync(info.path).size
    const actualSha = sha256File(info.path)
    if (actualSize !== info.size || actualSha !== info.sha256) {
      throw new Error(`registered artifact modified on disk for ${target}: expected ${String(info.sha256)}, got ${actualSha}`)
    }
  }
}

export async function planPromote({
  version,
  channel,
  rolloutPercentage,
  minSupportedVersion,
  urgency = 'normal',
  notesFile,
  baseUrl = DEFAULT_BASE_URL,
  offline = false,
  allowDirectStableReason,
  keyId = process.env.OMNIMUX_UPDATE_SIGNING_KEY_ID || 'k1',
  requireSignature = false,
  signingPrivateKey = process.env.OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY,
  ledgerDir,
  fetchImpl = fetch,
} = {}) {
  if (!version) throw new Error('--version is required for plan-promote')
  const normalizedVersion = version.replace(/^v/, '')
  const resolvedChannel = channel ?? channelForVersion(normalizedVersion)
  assertChannelVersionCompatible(normalizedVersion, resolvedChannel)
  const resolvedLedger = resolveLedgerDir(ledgerDir)
  const record = readJsonIfExists(candidateRecordPath(resolvedLedger, normalizedVersion))
  if (!record) throw new Error(`candidate ${normalizedVersion} is not registered`)
  if (!record.qualification?.passed) {
    throw new Error(`candidate ${normalizedVersion} is not qualified; run qualify first`)
  }
  if (!offline && record.qualification?.synthetic === true) {
    throw new Error(`candidate ${normalizedVersion} was qualified synthetically; re-run qualify with real artifacts before promoting`)
  }
  if (record.partial && !offline) {
    throw new Error(`partial candidate ${normalizedVersion} cannot be promoted to live channel ${resolvedChannel}`)
  }
  assertRegisteredArtifactsIntact(record)

  const hasBetaPromotion = (record.promotions ?? []).some(p => p.channel === 'beta')
  const directStableReason = typeof allowDirectStableReason === 'string' ? allowDirectStableReason.trim() : ''
  if (resolvedChannel === 'stable' && !hasBetaPromotion && directStableReason.replace(/\s+/gu, '').length < 10) {
    throw new Error(
      'stable promotion requires a prior beta promotion in the candidate ledger or --allow-direct-stable-reason (at least 10 non-whitespace chars)',
    )
  }

  const resolvedRollout = rolloutPercentage === undefined
    ? (resolvedChannel === 'stable' ? 10 : 100)
    : parseRolloutPercentage(rolloutPercentage)

  let liveVersion = null
  let savedSnapshotDir = null
  if (!offline) {
    const live = await fetchLiveManifest({ channel: resolvedChannel, baseUrl, fetchImpl })
    if (live) {
      liveVersion = live.version
      savedSnapshotDir = await captureLiveChannelSnapshot({
        ledgerDir: resolvedLedger,
        channel: resolvedChannel,
        baseUrl,
        liveManifest: live,
        fetchImpl,
      })
    }
    await assertRemoteVersionAdvances({
      version: normalizedVersion,
      channel: resolvedChannel,
      baseUrl,
      fetchImpl,
      log: () => undefined,
    })
  }

  const requiredPlatforms = record.partial
    ? Object.keys(record.artifacts).map(target => ({
      'darwin-arm64': 'mac-arm64',
      'darwin-x64': 'mac-x64',
      'win32-x64': 'windows',
    })[target]).filter(Boolean)
    : ['mac-arm64', 'mac-x64', 'windows']

  let notes = { zh: [], en: [] }
  if (notesFile !== undefined) {
    const resolvedNotes = resolve(notesFile)
    if (!existsSync(resolvedNotes)) {
      throw new Error(`--notes-file does not exist: ${resolvedNotes}`)
    }
    notes = parseReleaseNotesInput({ notesFile: resolvedNotes })
  }

  const built = buildManifestV2(record.artifactsDir, {
    version: normalizedVersion,
    channel: resolvedChannel,
    requiredPlatforms,
    baseUrl,
    dshVersion: record.dshRuntimeVersion ?? undefined,
    minSupportedVersion: minSupportedVersion || undefined,
    urgency,
    rolloutPercentage: resolvedRollout,
    notes,
  })

  const stagedDir = join(resolvedLedger, 'candidates', normalizedVersion, 'staged', resolvedChannel)
  const v1Path = join(stagedDir, 'api', 'desktop', `version-${resolvedChannel}.json`)
  const v2Path = join(stagedDir, 'api', 'desktop', 'v2', `${resolvedChannel}.json`)
  const sigPath = `${v2Path}.sig`
  mkdirSync(dirname(v2Path), { recursive: true })
  const serializedV1 = `${JSON.stringify(built.metadata, null, 2)}\n`
  const serializedV2 = `${JSON.stringify(built.manifestV2, null, 2)}\n`
  const hasKey = typeof signingPrivateKey === 'string' && signingPrivateKey.trim().length > 0
  if (requireSignature && !hasKey) {
    throw new Error('OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY is required when --require-signature is set')
  }
  const signatureEnvelope = hasKey
    ? signManifestBytes(Buffer.from(serializedV2, 'utf8'), { privateKey: signingPrivateKey, keyId })
    : null
  atomicWriteBytes(v1Path, Buffer.from(serializedV1, 'utf8'))
  atomicWriteBytes(v2Path, Buffer.from(serializedV2, 'utf8'))
  if (signatureEnvelope) {
    atomicWriteBytes(sigPath, Buffer.from(`${JSON.stringify(signatureEnvelope, null, 2)}\n`, 'utf8'))
  } else {
    rmSync(sigPath, { force: true })
  }
  const stagedFileDigests = {
    v1: sha256File(v1Path),
    v2: sha256File(v2Path),
    sig: signatureEnvelope ? sha256File(sigPath) : null,
  }

  const planBase = {
    schemaVersion: 1,
    planType: 'promote',
    createdAt: new Date().toISOString(),
    version: normalizedVersion,
    channel: resolvedChannel,
    partial: Boolean(record.partial),
    offline,
    baseUrl,
    previousLiveVersion: liveVersion,
    savedSnapshotDir,
    rolloutPercentage: resolvedRollout,
    urgency,
    minSupportedVersion: minSupportedVersion || null,
    signed: signatureEnvelope !== null,
    keyId: signatureEnvelope?.keyId ?? null,
    directStableBypassReason: directStableReason || null,
    artifacts: built.manifestV2.artifacts,
    stagedDir,
    stagedFiles: {
      v1: v1Path,
      v2: v2Path,
      sig: signatureEnvelope ? sigPath : null,
    },
    stagedFileDigests,
    pluginTiersSnapshot: record.pluginTiersSnapshot,
    qualificationSummary: {
      passed: record.qualification.passed,
      synthetic: record.qualification.synthetic,
      drillPassedCount: record.qualification.drill?.passedCount ?? 0,
    },
  }
  const approvalHash = computeApprovalHash(planBase)
  const planPath = join(resolvedLedger, 'candidates', normalizedVersion, 'plans', `promote-${resolvedChannel}-${safeTimestampSlug()}.json`)
  const plan = {
    ...planBase,
    approvalHash,
    approvalSummaryZh: `准备将桌面端 ${normalizedVersion} 晋升到 ${resolvedChannel === 'stable' ? '正式版' : '测试版'}渠道（灰度比例 ${String(resolvedRollout)}%，${signatureEnvelope ? '已签名' : '未签名'}，${resolvedChannel === 'stable' ? '将更新官网默认下载直链' : '不影响官网默认下载直链'}）。确认码：${approvalHash}`,
    executeCommand: `corepack pnpm release:ctl execute-plan --plan ${planPath} --confirm-human-approval ${approvalHash} --json`,
  }
  atomicWriteJson(planPath, plan)
  appendAudit(resolvedLedger, {
    event: 'plan-created',
    planType: 'promote',
    version: normalizedVersion,
    channel: resolvedChannel,
    rolloutPercentage: resolvedRollout,
    approvalHash,
    planPath,
  })
  return { ok: true, planPath, plan }
}

export async function planRollout({
  version,
  channel,
  rolloutPercentage,
  minSupportedVersion,
  urgency,
  baseUrl = DEFAULT_BASE_URL,
  liveManifestFile,
  keyId = process.env.OMNIMUX_UPDATE_SIGNING_KEY_ID || 'k1',
  requireSignature = false,
  signingPrivateKey = process.env.OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY,
  ledgerDir,
  fetchImpl = fetch,
} = {}) {
  if (!version) throw new Error('--version is required for plan-rollout')
  if (rolloutPercentage === undefined) throw new Error('--rollout-percentage is required for plan-rollout')
  const normalizedVersion = version.replace(/^v/, '')
  const resolvedChannel = channel ?? channelForVersion(normalizedVersion)
  const resolvedLedger = resolveLedgerDir(ledgerDir)
  const record = readJsonIfExists(candidateRecordPath(resolvedLedger, normalizedVersion))
  const candidateArtifacts = record
    ? Object.fromEntries(Object.entries(record.artifacts).map(([target, info]) => [
      target,
      {
        url: `${baseUrl.replace(/\/$/u, '')}/releases/v${normalizedVersion}/${info.filename}`,
        sha256: info.sha256,
        size: info.size,
      },
    ]))
    : undefined

  let providedLiveManifest
  if (liveManifestFile) {
    const parsed = JSON.parse(readFileSync(resolve(liveManifestFile), 'utf8'))
    providedLiveManifest = {
      source: parsed?.schemaVersion === 2 ? 'v2' : 'v1',
      version: parsed?.version,
      channel: parsed?.channel ?? resolvedChannel,
      manifest: parsed,
    }
  }

  const rolloutPlan = await planRolloutUpdate({
    version: normalizedVersion,
    channel: resolvedChannel,
    rolloutPercentage,
    baseUrl,
    fetchImpl,
    signingPrivateKey,
    keyId,
    requireSignature,
    minSupportedVersion,
    urgency,
    candidateArtifacts,
    liveManifest: providedLiveManifest,
  })

  const planBase = {
    schemaVersion: 1,
    planType: 'rollout',
    createdAt: new Date().toISOString(),
    version: normalizedVersion,
    channel: resolvedChannel,
    baseUrl,
    beforePercentage: rolloutPlan.beforePercentage,
    afterPercentage: rolloutPlan.afterPercentage,
    changed: rolloutPlan.changed,
    signed: rolloutPlan.signed,
    keyId: rolloutPlan.keyId,
    urgency: rolloutPlan.manifest.urgency,
    minSupportedVersion: rolloutPlan.manifest.minSupportedVersion ?? null,
    uploadKeys: rolloutPlan.changed ? [rolloutPlan.v2Key, ...(rolloutPlan.sigKey ? [rolloutPlan.sigKey] : [])] : [],
  }
  const approvalHash = computeApprovalHash(planBase)
  const planPath = join(
    resolvedLedger,
    'candidates',
    normalizedVersion,
    'plans',
    `rollout-${resolvedChannel}-${String(rolloutPlan.afterPercentage)}-${safeTimestampSlug()}.json`,
  )
  const plan = {
    ...planBase,
    approvalHash,
    approvalSummaryZh: `准备将 ${resolvedChannel === 'stable' ? '正式版' : '测试版'}渠道 ${normalizedVersion} 的灰度放量比例从 ${String(rolloutPlan.beforePercentage)}% 调整至 ${String(rolloutPlan.afterPercentage)}%（仅修改更新清单，不重新上传安装包）。确认码：${approvalHash}`,
    executeCommand: `corepack pnpm release:ctl execute-plan --plan ${planPath} --confirm-human-approval ${approvalHash} --json`,
  }
  atomicWriteJson(planPath, plan)
  appendAudit(resolvedLedger, {
    event: 'plan-created',
    planType: 'rollout',
    version: normalizedVersion,
    channel: resolvedChannel,
    beforePercentage: plan.beforePercentage,
    afterPercentage: plan.afterPercentage,
    approvalHash,
    planPath,
  })
  return { ok: true, planPath, plan }
}

export async function planStopBleed({
  channel,
  expectedLiveVersion,
  targetVersion,
  reason,
  snapshotDir,
  baseUrl = DEFAULT_BASE_URL,
  liveManifestFile,
  offline = false,
  publicKey = process.env.OMNIMUX_UPDATE_PUBLIC_KEY,
  requireSignature = false,
  ledgerDir,
  fetchImpl = fetch,
} = {}) {
  const resolvedLedger = resolveLedgerDir(ledgerDir)
  const normalizedTarget = targetVersion?.replace(/^v/, '')
  const normalizedExpected = expectedLiveVersion?.replace(/^v/, '')
  const resolvedSnapshotDir = snapshotDir
    ? resolve(snapshotDir)
    : channel && normalizedTarget
      ? channelSnapshotDir(resolvedLedger, channel, normalizedTarget)
      : undefined

  let providedLiveManifest
  if (liveManifestFile) {
    const parsed = JSON.parse(readFileSync(resolve(liveManifestFile), 'utf8'))
    providedLiveManifest = {
      source: parsed?.schemaVersion === 2 ? 'v2' : 'v1',
      version: parsed?.version,
      channel: parsed?.channel ?? channel,
      manifest: parsed,
    }
  }

  const rollbackPlan = await planStopBleedRollback({
    channel,
    expectedLiveVersion: normalizedExpected,
    targetVersion: normalizedTarget,
    snapshotDir: resolvedSnapshotDir,
    reason,
    baseUrl,
    fetchImpl,
    publicKey,
    requireSignature,
    skipReachability: offline,
    liveManifest: providedLiveManifest,
  })

  const warningZh = '紧急止血回切仅拦截尚未升级的设备；已升级到问题版本的设备不会自动降级，须随后发布更高版本号的修复包向前覆盖。'
  const planBase = {
    schemaVersion: 1,
    planType: 'stop-bleed',
    createdAt: new Date().toISOString(),
    channel: rollbackPlan.channel,
    expectedLiveVersion: rollbackPlan.expectedLiveVersion,
    targetVersion: rollbackPlan.targetVersion,
    reason: rollbackPlan.reason,
    offline,
    baseUrl,
    snapshotDir: resolvedSnapshotDir,
    signatureVerified: rollbackPlan.signatureVerified,
    uploadKeys: rollbackPlan.uploadKeys,
    warningZh,
  }
  const approvalHash = computeApprovalHash(planBase)
  const planPath = join(
    resolvedLedger,
    'channels',
    rollbackPlan.channel,
    'plans',
    `stop-bleed-${rollbackPlan.targetVersion}-${safeTimestampSlug()}.json`,
  )
  const plan = {
    ...planBase,
    approvalHash,
    approvalSummaryZh: `紧急止血：准备将 ${rollbackPlan.channel === 'stable' ? '正式版' : '测试版'}渠道清单从 ${rollbackPlan.expectedLiveVersion} 回切到已归档版本 ${rollbackPlan.targetVersion}（原因：${rollbackPlan.reason}）。${warningZh} 确认码：${approvalHash}`,
    executeCommand: `corepack pnpm release:ctl execute-plan --plan ${planPath} --confirm-human-approval ${approvalHash} --json`,
  }
  atomicWriteJson(planPath, plan)
  appendAudit(resolvedLedger, {
    event: 'plan-created',
    planType: 'stop-bleed',
    channel: plan.channel,
    expectedLiveVersion: plan.expectedLiveVersion,
    targetVersion: plan.targetVersion,
    approvalHash,
    planPath,
  })
  return { ok: true, planPath, plan }
}

function runCommandOrThrow(command, args, { cwd, env }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      rejectPromise(new Error(`${command} ${args.join(' ')} timed out after 1800000ms`))
    }, 30 * 60 * 1000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      rejectPromise(error)
    })
    child.on('close', (status, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (status !== 0) {
        const exitLabel = signal ? `terminated by signal ${signal}` : `exited ${String(status)}`
        rejectPromise(new Error(`${command} ${args.join(' ')} ${exitLabel}\n${(stderr || stdout).trim()}`))
        return
      }
      resolvePromise(stdout)
    })
  })
}

export async function executePlan({
  planPath,
  confirmHumanApproval,
  dryRun = false,
  skipPurge = false,
  ledgerDir,
  env: extraEnv,
} = {}) {
  if (!planPath) throw new Error('--plan is required for execute-plan')
  if (!confirmHumanApproval) {
    throw new Error('--confirm-human-approval <approvalHash> is required before executing any release plan')
  }
  const resolvedPlanPath = resolve(planPath)
  const plan = readJsonIfExists(resolvedPlanPath)
  if (!plan) throw new Error(`plan file not found: ${resolvedPlanPath}`)
  const expectedHash = computeApprovalHash(plan)
  if (confirmHumanApproval !== expectedHash || plan.approvalHash !== expectedHash) {
    throw new Error(`approvalHash mismatch: expected ${expectedHash}, received ${confirmHumanApproval}`)
  }

  const resolvedLedger = resolveLedgerDir(ledgerDir)
  const priorExecution = findExecutedApproval(resolvedLedger, expectedHash)
  if (priorExecution) {
    const when = priorExecution.executedAt ? ` at ${priorExecution.executedAt}` : ''
    const recovery = priorExecution.status === 'partial-executed' && priorExecution.recoveryCommand
      ? ` Run manual purge to complete recovery: ${priorExecution.recoveryCommand}`
      : ''
    throw new Error(
      `replay blocked: approvalHash ${expectedHash} was already ${String(priorExecution.status || 'executed')}${when}; generate a fresh plan.${recovery}`,
    )
  }

  const r2Script = join(APP_ROOT, 'scripts', 'r2-dist-sync.mjs')
  const purgeScript = join(APP_ROOT, 'scripts', 'cf-purge-cache.mjs')
  const env = { ...process.env, ...(extraEnv ?? {}), OMNIMUX_DIST_BASE_URL: plan.baseUrl ?? DEFAULT_BASE_URL }

  const buildPromoteArgs = (rec) => {
    const metadataDir = join(plan.stagedDir, 'api', 'desktop')
    return [
      r2Script, 'upload',
      '--version', plan.version,
      '--channel', plan.channel,
      '--dir', rec.artifactsDir,
      '--metadata-dir', metadataDir,
      ...(plan.partial ? ['--partial'] : []),
      '--skip-verify',
    ]
  }
  const buildRolloutArgs = () => [
    r2Script, 'rollout',
    '--version', plan.version,
    '--channel', plan.channel,
    '--rollout-percentage', String(plan.afterPercentage),
    ...(plan.minSupportedVersion ? ['--min-supported-version', plan.minSupportedVersion] : []),
    ...(plan.urgency ? ['--urgency', plan.urgency] : []),
    ...(plan.keyId ? ['--key-id', plan.keyId] : []),
    ...(plan.signed ? ['--require-signature'] : []),
    '--json',
  ]
  const buildStopBleedArgs = () => [
    r2Script, 'stop-bleed',
    '--channel', plan.channel,
    '--expected-live-version', plan.expectedLiveVersion,
    '--target-version', plan.targetVersion,
    '--snapshot-dir', plan.snapshotDir,
    '--reason', plan.reason,
    ...(plan.signatureVerified ? ['--require-signature'] : []),
    '--json',
  ]

  let promoteRec
  if (plan.planType === 'promote') {
    promoteRec = readJsonIfExists(candidateRecordPath(resolvedLedger, plan.version))
    if (!promoteRec) throw new Error(`candidate ${plan.version} missing from ledger`)
    assertRegisteredArtifactsIntact(promoteRec)
    for (const key of ['v1', 'v2', ...(plan.signed ? ['sig'] : [])]) {
      const stagedFile = plan.stagedFiles?.[key]
      if (!stagedFile || !existsSync(stagedFile)) {
        throw new Error(`staged manifest file missing for ${key}: ${String(stagedFile)}`)
      }
      const expectedDigest = plan.stagedFileDigests?.[key]
      if (expectedDigest && sha256File(stagedFile) !== expectedDigest) {
        throw new Error(`staged manifest file tampered for ${key}: ${stagedFile}`)
      }
    }
    if (!plan.signed) {
      const unexpectedSigPath = `${plan.stagedFiles.v2}.sig`
      if (existsSync(unexpectedSigPath)) {
        throw new Error(`unexpected staged signature file present for unsigned plan: ${unexpectedSigPath}`)
      }
    }
  }

  if (dryRun) {
    appendAudit(resolvedLedger, {
      event: 'plan-executed',
      dryRun: true,
      planType: plan.planType,
      channel: plan.channel,
      version: plan.version ?? plan.targetVersion,
      approvalHash: expectedHash,
      planPath: resolvedPlanPath,
    })
    const wouldRunArgs = plan.planType === 'promote'
      ? buildPromoteArgs(promoteRec).slice(1)
      : plan.planType === 'rollout'
        ? buildRolloutArgs().slice(1)
        : buildStopBleedArgs().slice(1)
    return {
      ok: true,
      dryRun: true,
      planType: plan.planType,
      approvalHash: expectedHash,
      channel: plan.channel,
      version: plan.version ?? plan.targetVersion,
      wouldRun: `r2-dist-sync ${wouldRunArgs.join(' ')}`,
    }
  }

  const markerPath = executedApprovalMarkerPath(resolvedLedger, expectedHash)
  mkdirSync(dirname(markerPath), { recursive: true })
  try {
    writeFileSync(
      markerPath,
      `${JSON.stringify({
        status: 'in-progress',
        approvalHash: expectedHash,
        planType: plan.planType,
        channel: plan.channel,
        version: plan.version ?? plan.targetVersion,
        pid: process.pid,
        startedAt: new Date().toISOString(),
      }, null, 2)}\n`,
      { flag: 'wx' },
    )
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error(`replay blocked: approvalHash ${expectedHash} is already in progress or executed; generate a fresh plan`, { cause: error })
    }
    throw error
  }

  const targetVer = plan.version ?? plan.targetVersion
  const recoveryCommand = `node app/scripts/cf-purge-cache.mjs --version ${targetVer} --channel ${plan.channel}`
  let r2Completed = false
  try {
    if (plan.planType === 'promote') {
      await runCommandOrThrow(process.execPath, buildPromoteArgs(promoteRec), { cwd: APP_ROOT, env })
      r2Completed = true
      if (!skipPurge && !plan.partial) {
        await runCommandOrThrow(process.execPath, [purgeScript, '--version', plan.version, '--channel', plan.channel], { cwd: APP_ROOT, env })
      }
      if (!plan.partial) {
        const updatedPromotions = [
          ...(promoteRec.promotions ?? []),
          {
            channel: plan.channel,
            rolloutPercentage: plan.rolloutPercentage,
            approvalHash: expectedHash,
            executedAt: new Date().toISOString(),
          },
        ]
        atomicWriteJson(candidateRecordPath(resolvedLedger, plan.version), { ...promoteRec, promotions: updatedPromotions })
      }
    } else if (plan.planType === 'rollout') {
      await runCommandOrThrow(process.execPath, buildRolloutArgs(), { cwd: APP_ROOT, env })
      r2Completed = true
      if (!skipPurge) {
        await runCommandOrThrow(process.execPath, [purgeScript, '--version', plan.version, '--channel', plan.channel], { cwd: APP_ROOT, env })
      }
      const recPath = candidateRecordPath(resolvedLedger, plan.version)
      const rec = readJsonIfExists(recPath)
      if (rec) {
        const updatedPromotions = [
          ...(rec.promotions ?? []),
          {
            channel: plan.channel,
            rolloutPercentage: plan.afterPercentage,
            approvalHash: expectedHash,
            executedAt: new Date().toISOString(),
          },
        ]
        atomicWriteJson(recPath, { ...rec, promotions: updatedPromotions })
      }
    } else if (plan.planType === 'stop-bleed') {
      await runCommandOrThrow(process.execPath, buildStopBleedArgs(), { cwd: APP_ROOT, env })
      r2Completed = true
      if (!skipPurge) {
        await runCommandOrThrow(process.execPath, [purgeScript, '--version', plan.targetVersion, '--channel', plan.channel], { cwd: APP_ROOT, env })
      }
    } else {
      throw new Error(`unknown planType: ${String(plan.planType)}`)
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const failedAt = new Date().toISOString()
    appendAudit(resolvedLedger, {
      event: 'plan-execution-failed',
      planType: plan.planType,
      channel: plan.channel,
      version: targetVer,
      approvalHash: expectedHash,
      planPath: resolvedPlanPath,
      r2Uploaded: r2Completed,
      ...(r2Completed ? { purgePending: true, recoveryCommand } : {}),
      error: message,
    })
    if (r2Completed) {
      if (!plan.partial) {
        atomicWriteJson(join(resolvedLedger, 'channels', plan.channel, 'state.json'), {
          channel: plan.channel,
          activeVersion: targetVer,
          lastPlanType: plan.planType,
          lastApprovalHash: expectedHash,
          purgePending: true,
          updatedAt: failedAt,
        })
        if (plan.planType === 'promote' && promoteRec) {
          const updatedPromotions = [
            ...(promoteRec.promotions ?? []),
            {
              channel: plan.channel,
              rolloutPercentage: plan.rolloutPercentage,
              approvalHash: expectedHash,
              purgePending: true,
              executedAt: failedAt,
            },
          ]
          atomicWriteJson(candidateRecordPath(resolvedLedger, plan.version), { ...promoteRec, promotions: updatedPromotions })
        } else if (plan.planType === 'rollout') {
          const recPath = candidateRecordPath(resolvedLedger, plan.version)
          const rec = readJsonIfExists(recPath)
          if (rec) {
            const updatedPromotions = [
              ...(rec.promotions ?? []),
              {
                channel: plan.channel,
                rolloutPercentage: plan.afterPercentage,
                approvalHash: expectedHash,
                purgePending: true,
                executedAt: failedAt,
              },
            ]
            atomicWriteJson(recPath, { ...rec, promotions: updatedPromotions })
          }
        }
      }
      writeApprovalMarker(markerPath, {
        status: 'partial-executed',
        approvalHash: expectedHash,
        planType: plan.planType,
        channel: plan.channel,
        version: targetVer,
        r2Uploaded: true,
        purgeFailed: true,
        purgePending: true,
        recoveryCommand,
        failedAt,
        error: message,
      })
      throw new Error(
        `R2 sync succeeded for ${plan.channel} ${targetVer} but CDN purge failed (${message}); approvalHash ${expectedHash} is locked as partial-executed. Run manual purge to recover: ${recoveryCommand}`,
        { cause: error },
      )
    }
    rmSync(markerPath, { force: true })
    throw error
  }

  const executedAt = new Date().toISOString()
  if (!plan.partial) {
    atomicWriteJson(join(resolvedLedger, 'channels', plan.channel, 'state.json'), {
      channel: plan.channel,
      activeVersion: plan.version ?? plan.targetVersion,
      lastPlanType: plan.planType,
      lastApprovalHash: expectedHash,
      updatedAt: executedAt,
    })
  }
  writeApprovalMarker(markerPath, {
    status: 'executed',
    approvalHash: expectedHash,
    planType: plan.planType,
    channel: plan.channel,
    version: plan.version ?? plan.targetVersion,
    planPath: resolvedPlanPath,
    executedAt,
  })
  appendAudit(resolvedLedger, {
    event: 'plan-executed',
    dryRun: false,
    planType: plan.planType,
    channel: plan.channel,
    version: plan.version ?? plan.targetVersion,
    approvalHash: expectedHash,
    planPath: resolvedPlanPath,
  })
  return {
    ok: true,
    dryRun: false,
    planType: plan.planType,
    channel: plan.channel,
    version: plan.version ?? plan.targetVersion,
    approvalHash: expectedHash,
  }
}

function parseFlags(argv) {
  const flags = {}
  const booleans = new Set(['json', 'dry-run', 'offline', 'synthetic', 'allow-partial', 'require-signature', 'skip-purge'])
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) throw new Error(`unexpected positional argument: ${token}`)
    const key = token.slice(2)
    if (booleans.has(key)) {
      flags[key] = true
      continue
    }
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`--${key} requires a value`)
    }
    flags[key] = next
    i += 1
  }
  return flags
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log('Usage: release-ctl.mjs <status|preflight|register|qualify|plan-promote|plan-rollout|plan-stop-bleed|execute-plan> [options] [--json]')
    return
  }
  let flags
  try {
    flags = parseFlags(rest)
  } catch (error) {
    process.stderr.write(`release-ctl: ${error.message}\n`)
    process.exitCode = 2
    return
  }
  const asJson = Boolean(flags.json)
  let output
  switch (command) {
    case 'status':
      output = getStatus({ ledgerDir: flags['ledger-dir'] })
      break
    case 'preflight':
      output = runPreflight({ version: flags.version, channel: flags.channel })
      break
    case 'register':
      output = registerCandidate({
        version: flags.version,
        dir: flags.dir,
        allowPartial: Boolean(flags['allow-partial']),
        ledgerDir: flags['ledger-dir'],
      })
      break
    case 'qualify':
      output = await qualifyCandidate({
        version: flags.version,
        synthetic: Boolean(flags.synthetic),
        ledgerDir: flags['ledger-dir'],
      })
      break
    case 'plan-promote':
      output = await planPromote({
        version: flags.version,
        channel: flags.channel,
        rolloutPercentage: flags['rollout-percentage'],
        minSupportedVersion: flags['min-supported-version'],
        urgency: flags.urgency ?? 'normal',
        notesFile: flags['notes-file'],
        baseUrl: flags['base-url'] ?? DEFAULT_BASE_URL,
        offline: Boolean(flags.offline),
        allowDirectStableReason: flags['allow-direct-stable-reason'],
        keyId: flags['key-id'] ?? process.env.OMNIMUX_UPDATE_SIGNING_KEY_ID ?? 'k1',
        requireSignature: Boolean(flags['require-signature']),
        ledgerDir: flags['ledger-dir'],
      })
      break
    case 'plan-rollout':
      output = await planRollout({
        version: flags.version,
        channel: flags.channel,
        rolloutPercentage: flags['rollout-percentage'],
        minSupportedVersion: flags['min-supported-version'],
        urgency: flags.urgency,
        baseUrl: flags['base-url'] ?? DEFAULT_BASE_URL,
        liveManifestFile: flags['live-manifest'],
        keyId: flags['key-id'] ?? process.env.OMNIMUX_UPDATE_SIGNING_KEY_ID ?? 'k1',
        requireSignature: Boolean(flags['require-signature']),
        ledgerDir: flags['ledger-dir'],
      })
      break
    case 'plan-stop-bleed':
      output = await planStopBleed({
        channel: flags.channel,
        expectedLiveVersion: flags['expected-live-version'],
        targetVersion: flags['target-version'] ?? flags.version,
        reason: flags.reason,
        snapshotDir: flags['snapshot-dir'],
        baseUrl: flags['base-url'] ?? DEFAULT_BASE_URL,
        liveManifestFile: flags['live-manifest'],
        offline: Boolean(flags.offline),
        publicKey: flags['public-key'] ?? process.env.OMNIMUX_UPDATE_PUBLIC_KEY,
        requireSignature: Boolean(flags['require-signature']),
        ledgerDir: flags['ledger-dir'],
      })
      break
    case 'execute-plan':
      output = await executePlan({
        planPath: flags.plan,
        confirmHumanApproval: flags['confirm-human-approval'],
        dryRun: Boolean(flags['dry-run']),
        skipPurge: Boolean(flags['skip-purge']),
        ledgerDir: flags['ledger-dir'],
      })
      break
    default:
      process.stderr.write(`release-ctl: unknown command ${JSON.stringify(command)}\n`)
      process.exitCode = 2
      return
  }
  if (asJson) {
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
  } else {
    console.log(output.plan?.approvalSummaryZh ?? JSON.stringify(output, null, 2))
  }
  if (!output.ok) process.exitCode = 1
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  main().catch(error => {
    process.stderr.write(`release-ctl: ${error.message}\n`)
    process.exitCode = 1
  })
}
