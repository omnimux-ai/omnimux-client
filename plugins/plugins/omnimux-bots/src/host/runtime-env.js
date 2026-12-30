import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { looksSecret } from '../vendor/memory-entries.js'
import { detectSecrets, redactSecretsForLog } from '../vendor/secret-mask.js'
import { expandHome, isGuardedDataDir, realBeyond, within } from './folders.js'
import { BotError } from './state.js'

const execFileAsync = promisify(execFile)

export const MAX_ENV_PROFILES = 24
export const MAX_ENV_VARS = 32
export const MAX_PATH_PREPEND = 8
export const MAX_ENV_PROBES = 12
export const PROBE_TIMEOUT_MS = 5_000
export const PROBE_MAX_BUFFER = 64 * 1024
const OUTPUT_CLIP_CHARS = 600

const PROFILE_ID_RE = /^[a-zA-Z0-9_.-]{1,160}$/
const FORBIDDEN_PROFILE_IDS = new Set(['__proto__', 'constructor', 'prototype'])
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const RESERVED_ENV_PREFIXES = ['DSH_', 'OMNIMUX_', 'DYLD_']
const RESERVED_ENV_KEYS = new Set(['LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS', 'PATH'])
const SECRET_KEY_RE = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE|CERT)/i
const PYTHON_MODULE_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/
const BINARY_NAME_RE = /^[A-Za-z0-9._-]+$/

/** Validate that an env variable key and value carry no reserved hooks or credential material. */
export function assertSafeEnvVar(key, value) {
  const cleanKey = String(key ?? '').trim()
  if (!ENV_KEY_RE.test(cleanKey)) {
    throw new BotError('invalid', `Invalid environment variable name: "${cleanKey}".`)
  }
  const upper = cleanKey.toUpperCase()
  if (RESERVED_ENV_KEYS.has(upper) || RESERVED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix))) {
    throw new BotError('forbidden', `Environment variable "${cleanKey}" is reserved and cannot be overridden in an env profile.`)
  }
  if (SECRET_KEY_RE.test(cleanKey)) {
    throw new BotError('forbidden', `Environment variable "${cleanKey}" looks like a secret. Store secrets outside env profiles.`)
  }
  const cleanValue = String(value ?? '')
  if (cleanValue.length > 2048) {
    throw new BotError('invalid', `Value for "${cleanKey}" exceeds 2048 characters.`)
  }
  if (detectSecrets(cleanValue).length > 0 || looksSecret(`${cleanKey}=${cleanValue}`)) {
    throw new BotError('forbidden', `Value for "${cleanKey}" looks like a secret and was refused.`)
  }
  return [cleanKey, cleanValue]
}

/** Return true if targetPath overlaps any active private Bot directory or retained private archive. */
export async function isPrivateProtectedPath(targetPath, { bots = {}, privateArchives = [], resolveWorkspacePath } = {}) {
  if (typeof targetPath !== 'string' || targetPath.trim() === '') return false
  const canonical = await realBeyond(targetPath)
  const overlaps = (a, b) => within(a, b) || within(b, a)
  for (const bot of Object.values(bots ?? {})) {
    if (!bot || bot.private !== true) continue
    const wsDir = !bot.workDir && bot.workspaceId && typeof resolveWorkspacePath === 'function'
      ? resolveWorkspacePath(bot.workspaceId)
      : undefined
    for (const rawDir of [bot.workDir, wsDir, ...(bot.extraDirs ?? [])].filter(Boolean)) {
      if (overlaps(canonical, await realBeyond(rawDir))) return true
    }
  }
  for (const archive of Array.isArray(privateArchives) ? privateArchives : []) {
    if (!archive) continue
    for (const rawDir of [archive.workDir, archive.archivePath, ...(archive.extraDirs ?? [])].filter(Boolean)) {
      if (overlaps(canonical, await realBeyond(rawDir))) return true
    }
  }
  return false
}

/** Validate and normalize one declarative runtime env profile before persistence. */
export async function validateEnvProfile(raw, { teamDir, dataRoots, bots, privateArchives, resolveWorkspacePath } = {}) {
  const privacyOpts = { bots, privateArchives, resolveWorkspacePath }
  if (!raw || typeof raw !== 'object') {
    throw new BotError('invalid', 'Runtime environment profile must be an object.')
  }
  const id = String(raw.id ?? '').trim()
  if (!PROFILE_ID_RE.test(id) || FORBIDDEN_PROFILE_IDS.has(id)) {
    throw new BotError('invalid', 'Env profile id must contain only letters, digits, dots, underscores, or hyphens.')
  }
  const name = String(raw.name ?? '').trim()
  if (!name || name.length > 120) {
    throw new BotError('invalid', 'Env profile name is required (max 120 chars).')
  }
  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 500) : ''

  const pathPrepend = []
  const rawPaths = Array.isArray(raw.pathPrepend) ? raw.pathPrepend : []
  if (rawPaths.length > MAX_PATH_PREPEND) {
    throw new BotError('limit', `At most ${MAX_PATH_PREPEND} pathPrepend entries are allowed.`)
  }
  for (const item of rawPaths) {
    const expanded = expandHome(String(item ?? '').trim())
    if (!expanded || !isAbsolute(expanded)) {
      throw new BotError('invalid', `pathPrepend entries must be absolute paths: "${item}".`)
    }
    const canonical = await realBeyond(expanded)
    if (await isGuardedDataDir(canonical, { dataRoots, teamDir }) || await isPrivateProtectedPath(canonical, privacyOpts)) {
      throw new BotError('forbidden', `Protected data directory cannot be added to pathPrepend: ${canonical}`)
    }
    if (!pathPrepend.includes(canonical)) pathPrepend.push(canonical)
  }

  const envVars = {}
  const rawVars = raw.envVars && typeof raw.envVars === 'object' && !Array.isArray(raw.envVars) ? raw.envVars : {}
  const entries = Object.entries(rawVars)
  if (entries.length > MAX_ENV_VARS) {
    throw new BotError('limit', `At most ${MAX_ENV_VARS} envVars are allowed per profile.`)
  }
  for (const [k, v] of entries) {
    const [safeKey, safeVal] = assertSafeEnvVar(k, v)
    envVars[safeKey] = safeVal
  }

  const probes = []
  const rawProbes = Array.isArray(raw.probes) ? raw.probes : []
  if (rawProbes.length > MAX_ENV_PROBES) {
    throw new BotError('limit', `At most ${MAX_ENV_PROBES} probes are allowed per profile.`)
  }
  const seenProbeIds = new Set()
  for (let idx = 0; idx < rawProbes.length; idx += 1) {
    const probe = rawProbes[idx]
    if (!probe || typeof probe !== 'object') {
      throw new BotError('invalid', `Probe at index ${idx} must be an object.`)
    }
    const probeId = String(probe.id ?? `probe-${idx + 1}`).trim()
    if (!PROFILE_ID_RE.test(probeId) || seenProbeIds.has(probeId)) {
      throw new BotError('invalid', `Invalid or duplicate probe id: "${probeId}".`)
    }
    seenProbeIds.add(probeId)
    const label = typeof probe.label === 'string' && probe.label.trim() ? probe.label.trim().slice(0, 120) : probeId

    if (probe.kind === 'binary') {
      const target = String(probe.target ?? '').trim()
      const expandedTarget = expandHome(target)
      if (!target || (!isAbsolute(expandedTarget) && !BINARY_NAME_RE.test(target))) {
        throw new BotError('invalid', `Invalid binary probe target: "${target}".`)
      }
      if (isAbsolute(expandedTarget)) {
        const canonicalTarget = await realBeyond(expandedTarget)
        if (await isGuardedDataDir(canonicalTarget, { dataRoots, teamDir }) || await isPrivateProtectedPath(canonicalTarget, privacyOpts)) {
          throw new BotError('forbidden', `Protected data path cannot be used as binary probe target: ${canonicalTarget}`)
        }
      }
      const rawVersionArgs = probe.versionArgs ?? probe.version_args
      const versionArgs = Array.isArray(rawVersionArgs)
        ? rawVersionArgs.slice(0, 6).map(arg => String(arg))
        : ['--version']
      if (versionArgs.some(arg => arg.length > 120 || /[\u0000\r\n]/.test(arg))) {
        throw new BotError('invalid', `Invalid versionArgs on probe "${probeId}".`)
      }
      const rawExpected = probe.expectedSubstr ?? probe.expected_substr
      const expectedSubstr = typeof rawExpected === 'string' && rawExpected.trim()
        ? rawExpected.trim().slice(0, 120)
        : undefined
      probes.push({
        id: probeId,
        label,
        kind: 'binary',
        target: isAbsolute(expandedTarget) ? expandedTarget : target,
        versionArgs,
        ...(expectedSubstr ? { expectedSubstr } : {}),
      })
    } else if (probe.kind === 'python_module') {
      const mod = String(probe.module ?? '').trim()
      if (!PYTHON_MODULE_RE.test(mod)) {
        throw new BotError('invalid', `Invalid Python module name "${mod}" on probe "${probeId}".`)
      }
      const rawPythonPath = probe.pythonPath ?? probe.python_path
      const rawPy = typeof rawPythonPath === 'string' && rawPythonPath.trim()
        ? expandHome(rawPythonPath.trim())
        : 'python3'
      if (!isAbsolute(rawPy) && !BINARY_NAME_RE.test(rawPy)) {
        throw new BotError('invalid', `Invalid pythonPath "${rawPy}" on probe "${probeId}".`)
      }
      if (isAbsolute(rawPy)) {
        const canonicalPy = await realBeyond(rawPy)
        if (await isGuardedDataDir(canonicalPy, { dataRoots, teamDir }) || await isPrivateProtectedPath(canonicalPy, privacyOpts)) {
          throw new BotError('forbidden', `Protected data path cannot be used as pythonPath: ${canonicalPy}`)
        }
      }
      probes.push({
        id: probeId,
        label,
        kind: 'python_module',
        pythonPath: rawPy,
        module: mod,
      })
    } else if (probe.kind === 'path_exists') {
      const targetPath = expandHome(String(probe.path ?? '').trim())
      if (!targetPath || !isAbsolute(targetPath)) {
        throw new BotError('invalid', `path_exists probe "${probeId}" requires an absolute path.`)
      }
      if (await isPrivateProtectedPath(targetPath, privacyOpts)) {
        throw new BotError('forbidden', `Private protected path cannot be used in path_exists probe "${probeId}".`)
      }
      const rawEntryType = probe.entryType ?? probe.entry_type
      const entryType = rawEntryType === 'file' || rawEntryType === 'dir' ? rawEntryType : 'any'
      probes.push({
        id: probeId,
        label,
        kind: 'path_exists',
        path: targetPath,
        entryType,
      })
    } else {
      throw new BotError('invalid', `Unsupported probe kind "${String(probe.kind ?? '')}". Use binary, python_module, or path_exists.`)
    }
  }

  return {
    id,
    name,
    ...(description ? { description } : {}),
    pathPrepend,
    envVars,
    probes,
    updatedAt: Date.now(),
  }
}

function scrubOutput(value) {
  return redactSecretsForLog(String(value ?? '').replace(/\s+/g, ' ').trim()).slice(0, OUTPUT_CLIP_CHARS)
}

function buildProbeEnv(profile) {
  const sanitized = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    const upper = key.toUpperCase()
    if (RESERVED_ENV_KEYS.has(upper) && upper !== 'PATH') continue
    if (RESERVED_ENV_PREFIXES.some(prefix => upper.startsWith(prefix))) continue
    if (SECRET_KEY_RE.test(key)) continue
    sanitized[key] = value
  }
  const basePath = process.env.PATH ?? ''
  const nextPath = profile?.pathPrepend?.length
    ? [...profile.pathPrepend, basePath].filter(Boolean).join(delimiter)
    : basePath
  return {
    ...sanitized,
    ...(profile?.envVars ?? {}),
    PATH: nextPath,
  }
}

async function resolveBinaryCandidate(target, searchPath) {
  if (isAbsolute(target)) {
    return target
  }
  const parts = String(searchPath ?? '').split(delimiter).filter(Boolean)
  for (const dir of parts) {
    const candidate = join(dir, target)
    const linkInfo = await lstat(candidate).catch(() => undefined)
    if (linkInfo) return candidate
  }
  return undefined
}

async function inspectExecutablePath(candidatePath) {
  const linkInfo = await lstat(candidatePath).catch(() => undefined)
  if (!linkInfo) {
    return { ok: false, status: 'missing', message: `Executable not found: ${candidatePath}` }
  }
  const targetStat = await stat(candidatePath).catch(() => undefined)
  if (!targetStat) {
    return {
      ok: false,
      status: linkInfo.isSymbolicLink() ? 'broken-symlink' : 'missing',
      message: linkInfo.isSymbolicLink()
        ? `Broken symlink executable: ${candidatePath}`
        : `Unreadable executable path: ${candidatePath}`,
    }
  }
  if (!targetStat.isFile()) {
    return { ok: false, status: 'not-file', message: `Target is not a regular file: ${candidatePath}` }
  }
  if (process.platform !== 'win32') {
    const execOk = await access(candidatePath, fsConstants.X_OK).then(() => true, () => false)
    if (!execOk) {
      return { ok: false, status: 'not-executable', message: `File is not executable: ${candidatePath}` }
    }
  }
  const resolvedPath = await realpath(candidatePath).catch(() => candidatePath)
  return { ok: true, resolvedPath }
}

async function runExecProbe(command, args, env, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      env,
      shell: false,
      timeout: timeoutMs,
      maxBuffer: PROBE_MAX_BUFFER,
      windowsHide: true,
    })
    return { ok: true, code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut: false }
  } catch (err) {
    const timedOut = Boolean(err?.killed && err?.signal) || err?.code === 'ETIMEDOUT'
    return {
      ok: false,
      code: typeof err?.code === 'number' ? err.code : null,
      stdout: String(err?.stdout ?? ''),
      stderr: String(err?.stderr ?? err?.message ?? ''),
      timedOut,
    }
  }
}

async function runSingleProbe(probe, env, { dataRoots, teamDir, bots, privateArchives, resolveWorkspacePath, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const startedAt = Date.now()
  const privacyOpts = { bots, privateArchives, resolveWorkspacePath }
  if (probe.kind === 'path_exists') {
    const target = resolve(expandHome(probe.path))
    if (await isGuardedDataDir(target, { dataRoots, teamDir }) || await isPrivateProtectedPath(target, privacyOpts)) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'guarded', message: 'Protected data path refused.', durationMs: Date.now() - startedAt }
    }
    const linkInfo = await lstat(target).catch(() => undefined)
    if (!linkInfo) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'missing', message: `Path not found: ${target}`, durationMs: Date.now() - startedAt }
    }
    const targetStat = await stat(target).catch(() => undefined)
    if (!targetStat) {
      return {
        id: probe.id,
        label: probe.label,
        kind: probe.kind,
        ok: false,
        status: linkInfo.isSymbolicLink() ? 'broken-symlink' : 'missing',
        message: linkInfo.isSymbolicLink() ? `Broken symlink: ${target}` : `Unreadable path: ${target}`,
        durationMs: Date.now() - startedAt,
      }
    }
    if (probe.entryType === 'file' && !targetStat.isFile()) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'wrong-type', message: `Expected file, found directory: ${target}`, durationMs: Date.now() - startedAt }
    }
    if (probe.entryType === 'dir' && !targetStat.isDirectory()) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'wrong-type', message: `Expected directory, found file: ${target}`, durationMs: Date.now() - startedAt }
    }
    return { id: probe.id, label: probe.label, kind: probe.kind, ok: true, status: 'ok', message: `Exists (${await realpath(target).catch(() => target)})`, durationMs: Date.now() - startedAt }
  }

  if (probe.kind === 'binary') {
    const candidate = await resolveBinaryCandidate(probe.target, env.PATH)
    if (!candidate) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'missing', message: `Command not found on PATH: ${probe.target}`, durationMs: Date.now() - startedAt }
    }
    if (await isGuardedDataDir(await realBeyond(candidate), { dataRoots, teamDir }) || await isPrivateProtectedPath(candidate, privacyOpts)) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'guarded', message: 'Protected data executable refused.', durationMs: Date.now() - startedAt }
    }
    const check = await inspectExecutablePath(candidate)
    if (!check.ok) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: check.status, message: check.message, durationMs: Date.now() - startedAt }
    }
    if (await isGuardedDataDir(check.resolvedPath, { dataRoots, teamDir }) || await isPrivateProtectedPath(check.resolvedPath, privacyOpts)) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'guarded', message: 'Protected data executable refused.', durationMs: Date.now() - startedAt }
    }
    const run = await runExecProbe(check.resolvedPath, probe.versionArgs ?? ['--version'], env, timeoutMs)
    const combined = scrubOutput(run.stdout || run.stderr)
    if (run.timedOut) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'timeout', message: `Probe timed out after ${timeoutMs}ms`, resolvedPath: check.resolvedPath, durationMs: Date.now() - startedAt }
    }
    if (!run.ok) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'nonzero-exit', message: combined || `Exited with code ${run.code}`, resolvedPath: check.resolvedPath, durationMs: Date.now() - startedAt }
    }
    if (probe.expectedSubstr && !combined.includes(probe.expectedSubstr)) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'version-mismatch', message: `Output did not include "${probe.expectedSubstr}": ${combined}`, resolvedPath: check.resolvedPath, durationMs: Date.now() - startedAt }
    }
    return { id: probe.id, label: probe.label, kind: probe.kind, ok: true, status: 'ok', message: combined || 'ok', resolvedPath: check.resolvedPath, durationMs: Date.now() - startedAt }
  }

  if (probe.kind === 'python_module') {
    const pyCandidate = await resolveBinaryCandidate(probe.pythonPath || 'python3', env.PATH)
    if (!pyCandidate) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'missing', message: `Python interpreter not found: ${probe.pythonPath || 'python3'}`, durationMs: Date.now() - startedAt }
    }
    if (await isGuardedDataDir(await realBeyond(pyCandidate), { dataRoots, teamDir }) || await isPrivateProtectedPath(pyCandidate, privacyOpts)) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'guarded', message: 'Protected data interpreter refused.', durationMs: Date.now() - startedAt }
    }
    const pyCheck = await inspectExecutablePath(pyCandidate)
    if (!pyCheck.ok) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: pyCheck.status, message: pyCheck.message, durationMs: Date.now() - startedAt }
    }
    if (await isGuardedDataDir(pyCheck.resolvedPath, { dataRoots, teamDir }) || await isPrivateProtectedPath(pyCheck.resolvedPath, privacyOpts)) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'guarded', message: 'Protected data interpreter refused.', durationMs: Date.now() - startedAt }
    }
    const code = 'import importlib, sys; m = importlib.import_module(sys.argv[1]); print(getattr(m, "__version__", "ok"))'
    const run = await runExecProbe(pyCheck.resolvedPath, ['-c', code, probe.module], env, timeoutMs)
    const combined = scrubOutput(run.stdout || run.stderr)
    if (run.timedOut) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'timeout', message: `Python module check timed out after ${timeoutMs}ms`, resolvedPath: pyCheck.resolvedPath, durationMs: Date.now() - startedAt }
    }
    if (!run.ok) {
      return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'missing-module', message: combined || `Failed to import module "${probe.module}"`, resolvedPath: pyCheck.resolvedPath, durationMs: Date.now() - startedAt }
    }
    return { id: probe.id, label: probe.label, kind: probe.kind, ok: true, status: 'ok', message: `${probe.module} (${combined || 'ok'})`, resolvedPath: pyCheck.resolvedPath, durationMs: Date.now() - startedAt }
  }

  return { id: probe.id, label: probe.label, kind: probe.kind, ok: false, status: 'invalid', message: 'Unsupported probe kind.', durationMs: Date.now() - startedAt }
}

/** Execute all declarative probes in an env profile without invoking a shell. */
export async function checkEnvProfile(profile, { dataRoots, teamDir, bots, privateArchives, resolveWorkspacePath, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  if (!profile) {
    throw new BotError('not-found', 'Runtime environment profile not found.')
  }
  const env = buildProbeEnv(profile)
  const results = []
  for (const probe of profile.probes ?? []) {
    results.push(await runSingleProbe(probe, env, { dataRoots, teamDir, bots, privateArchives, resolveWorkspacePath, timeoutMs }))
  }
  const passed = results.filter(item => item.ok).length
  const failed = results.length - passed
  return {
    profileId: profile.id,
    profileName: profile.name,
    checkedAt: Date.now(),
    status: results.length === 0 ? 'unchecked' : (failed === 0 ? 'ready' : 'failed'),
    passed,
    failed,
    total: results.length,
    probes: results,
  }
}

/** Format a compact, cache-safe dynamic systemPrompt.context block for an active env profile. */
export function renderRuntimeEnvContext(profile) {
  if (!profile) return ''
  const lines = [
    '## Active runtime environment profile',
    `Profile: ${profile.name} (${profile.id})`,
  ]
  if (Array.isArray(profile.pathPrepend) && profile.pathPrepend.length > 0) {
    lines.push(`PATH prepend: ${profile.pathPrepend.join(delimiter)}`)
  }
  const envEntries = Object.entries(profile.envVars ?? {})
  if (envEntries.length > 0) {
    lines.push(`Non-secret env vars: ${envEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`)
  }
  if (profile.lastCheck && typeof profile.lastCheck === 'object') {
    const summary = profile.lastCheck.status === 'ready'
      ? `ready (${profile.lastCheck.passed}/${profile.lastCheck.total} passed)`
      : `${profile.lastCheck.status} (${profile.lastCheck.passed ?? 0}/${profile.lastCheck.total ?? 0} passed)`
    lines.push(`Last probe check: ${summary}`)
    for (const probe of profile.lastCheck.probes ?? []) {
      if (!probe.ok) {
        lines.push(`- Probe failed [${probe.status}] ${probe.id}: ${probe.message}`)
      }
    }
  } else {
    lines.push('Last probe check: not run yet (call omnimux_bot_env with action="check").')
  }
  return lines.join('\n')
}
