import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify, stripVTControlCharacters } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { probeClaudeCliModels, probeKimiCliModels } from './cli-subscription-models.js'
import { getAcpAgent, getKnownAgent, KNOWN_AGENTS } from './cli-registry.js'
import { probeAcpCliSession, runAcpCliText } from './acp-cli.js'
import { readLocalCliOAuthGrant } from './cli-credential-import.js'
import { normalizePiAiInputModalities, normalizePiAiReasoningEfforts, positiveInt } from './reasoning-efforts.js'

const execFileAsync = promisify(execFile)

export { KNOWN_AGENTS } from './cli-registry.js'

function extraBinDirs(home, fsImpl) {
  const dirs = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.kimi-code', 'bin'),
    path.join(home, '.grok', 'bin'),
    path.join(home, '.codeium', 'windsurf', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, 'Library', 'pnpm'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  try {
    const nvmRoot = path.join(home, '.nvm', 'versions', 'node')
    const versions = fsImpl.readdirSync(nvmRoot).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    for (const version of versions) dirs.push(path.join(nvmRoot, version, 'bin'))
  } catch {
    // No nvm install; ignore.
  }
  return dirs
}

/**
 * Build a PATH string widened with common user binary locations (nvm, Homebrew,
 * Volta, bun, etc.) so GUI launches find CLIs consistently across scan, auth
 * probing, and fallback execution.
 * @param {string} [binPath]
 * @param {{ home?: string, env?: Record<string, string|undefined>, fsImpl?: typeof fs, platform?: string }} [options]
 */
export function buildAugmentedPath(binPath = '', options = {}) {
  const env = options.env || process.env
  const fsImpl = options.fsImpl || fs
  const platform = options.platform || process.platform
  const home = options.home || env.HOME || os.homedir()
  const delimiter = platform === 'win32' ? ';' : ':'
  const current = String(env.PATH || '').split(delimiter).filter(Boolean)
  const parts = [
    binPath && (binPath.includes('/') || binPath.includes('\\')) ? path.dirname(binPath) : '',
    ...current,
    ...extraBinDirs(home, fsImpl),
  ].filter(Boolean)
  return [...new Set(parts)].join(delimiter)
}

/**
 * Resolve an executable name to the absolute path PATH would pick. A missing
 * name is an empty string, never a guess; an explicit path is resolved as-is.
 * @param {string} bin
 * @param {{ home?: string, env?: Record<string, string|undefined>, fsImpl?: typeof fs, platform?: string }} [options]
 */
export function resolveBinPath(bin, options = {}) {
  const env = options.env || process.env
  const fsImpl = options.fsImpl || fs
  const platform = options.platform || process.platform
  const raw = String(bin || '').trim()
  if (!raw) return ''
  const realpath = (value) => {
    try {
      return typeof fsImpl.realpathSync === 'function' ? fsImpl.realpathSync(value) : value
    } catch {
      return value
    }
  }
  const executable = (candidate) => {
    try {
      if (typeof fsImpl.accessSync !== 'function') return true
      fsImpl.accessSync(candidate, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  if (raw.includes('/') || raw.includes('\\')) {
    try {
      if (!fsImpl.existsSync(raw)) return ''
    } catch {
      return ''
    }
    return executable(raw) ? realpath(raw) : ''
  }
  const home = options.home || env.HOME || os.homedir()
  const pathDirs = String(env.PATH || '').split(platform === 'win32' ? ';' : ':').filter(Boolean)
  const dirs = [...new Set([...pathDirs, ...extraBinDirs(home, fsImpl)])]
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of dirs) {
    for (const extension of extensions) {
      const candidate = path.join(dir, raw + extension)
      try {
        if (!fsImpl.existsSync(candidate)) continue
      } catch {
        continue
      }
      if (executable(candidate)) return realpath(candidate)
    }
  }
  return ''
}

const PROBE_TIMEOUT_MS = 5000

const SAFE_MODEL_REGEX = /^[a-zA-Z0-9_.:/-]+$/

/**
 * Validates that an agent model identifier is safe to pass as a CLI option value.
 * Disallows empty strings, leading hyphens (which could trigger option parsing bugs),
 * and special shell characters.
 * @param {any} model
 * @returns {boolean}
 */
export function isSafeAgentModel(model) {
  if (typeof model !== 'string') return false
  const trimmed = model.trim()
  if (!trimmed || trimmed.startsWith('-')) return false
  return SAFE_MODEL_REGEX.test(trimmed)
}

const MODEL_CACHE_TTL_MS = 5 * 60 * 1000
const ACP_ACCOUNT_CACHE_TTL_MS = 5000
const ACP_DISPLAY_CACHE_TTL_MS = 30_000
const CODEX_MODELS_MAX_BUFFER = 8 * 1024 * 1024
const CODEX_MODELS_ENDPOINT = 'https://chatgpt.com/backend-api/codex/models'
const CODEX_MODELS_HTTP_TIMEOUT_MS = 15_000
const CODEX_SEMVER_RE = /\b(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)\b/
const VERSION_CACHE_LIMIT = 64
const versionCacheByRunner = new WeakMap()

function resolveCliLaunch(bin, options) {
  const binPath = options.binPath || resolveBinPath(bin, options)
  const env = options.env || process.env
  return {
    binPath,
    bin: binPath || bin,
    env: { ...env, HOME: options.home || env.HOME || os.homedir(), PATH: buildAugmentedPath(binPath, options) },
  }
}

/** Resolve the same executable and environment for discovery, sign-in and execution. */
export function resolveAgentCliCommand(id, options = {}) {
  const agent = getKnownAgent(id)
  if (!agent) return null
  const { binPath, bin, env } = resolveCliLaunch(agent.bin, options)
  return binPath || options.allowUnresolved === true ? { bin, env } : null
}

function codexVisibleModels(payload) {
  if (!Array.isArray(payload?.models)) return []
  const models = new Map()
  for (const row of payload.models) {
    const id = row?.slug || row?.id
    if (row?.visibility !== 'list' || !isSafeAgentModel(id) || models.has(id.trim())) continue
    const cleanId = id.trim()
    const name = typeof row.display_name === 'string' ? row.display_name.trim() : ''
    const contextWindow = positiveInt(row.context_window)
    const input = normalizePiAiInputModalities(row.input_modalities)
    const reasoningEfforts = Array.isArray(row.supported_reasoning_levels)
      ? (normalizePiAiReasoningEfforts(row.supported_reasoning_levels) ?? false)
      : undefined
    models.set(cleanId, {
      id: cleanId,
      ...(name ? { name } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(input ? { input } : {}),
      ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
    })
  }
  return [...models.values()]
}

function extractSemver(text) {
  return typeof text === 'string' ? (CODEX_SEMVER_RE.exec(text)?.[1] ?? '') : ''
}

async function readBoundedText(response, maxBytes) {
  const lengthHeader = Number(response?.headers?.get?.('content-length'))
  if (Number.isFinite(lengthHeader) && lengthHeader > maxBytes) {
    await response.body?.cancel?.().catch((err) => {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] codex response cancel failed:', err?.name || 'error')
    })
    throw new Error('response-too-large')
  }
  const reader = response?.body?.getReader?.()
  if (reader) {
    const chunks = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
      total += bytes.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch((err) => {
          if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] codex reader cancel failed:', err?.name || 'error')
        })
        throw new Error('response-too-large')
      }
      chunks.push(bytes)
    }
    const merged = Buffer.concat(chunks, total)
    return new TextDecoder('utf-8', { fatal: true }).decode(merged)
  }
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error('response-too-large')
  }
  return text
}

async function fetchCodexAccountModels(command, options = {}) {
  const parsed = readLocalCliOAuthGrant('codex', {
    env: command.env,
    fsImpl: options.fsImpl,
    cliSignedIn: true,
  })
  if (!parsed?.ok) return []
  const access = typeof parsed.grant?.payload?.access === 'string' ? parsed.grant.payload.access : ''
  const accountId = typeof parsed.grant?.payload?.accountId === 'string' ? parsed.grant.payload.accountId : ''
  if (!access || !accountId) return []

  let clientVersion = extractSemver(options.cliVersion || command.version)
  if (!clientVersion) {
    const versionProbe = await probeAgentVersion(command, options.run ?? execFileAsync)
    clientVersion = extractSemver(versionProbe.version)
  }
  if (!clientVersion) return []

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') return []

  const timeoutMs = Number.isFinite(options.httpTimeoutMs) && options.httpTimeoutMs > 0
    ? options.httpTimeoutMs
    : CODEX_MODELS_HTTP_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal
  const url = `${CODEX_MODELS_ENDPOINT}?client_version=${encodeURIComponent(clientVersion)}`

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${access}`,
        'ChatGPT-Account-Id': accountId,
        'User-Agent': `codex_cli_rs/${clientVersion}`,
        Accept: 'application/json',
      },
      signal,
    })
    if (!response?.ok) return []
    const text = await readBoundedText(response, CODEX_MODELS_MAX_BUFFER)
    const payload = JSON.parse(text)
    return codexVisibleModels(payload)
  } catch (error) {
    if (process.env.OMNIMUX_DEBUG) {
      console.debug('[omnimux] codex account models fallback failed:', error?.code || error?.name || 'error')
    }
    return []
  }
}

/** Codex may return the bundled catalogue with exit 0 when online resolution fails. */
async function probeCodexCliModels(command, options = {}) {
  const { bin, env } = command
  const run = options.run ?? execFileAsync
  const query = async (args) => {
    const { stdout } = await run(bin, args, {
      timeout: 10000,
      maxBuffer: CODEX_MODELS_MAX_BUFFER,
      encoding: 'utf8',
      env,
    })
    return JSON.parse(stdout)
  }
  try {
    const reported = await query(['debug', 'models'])
    const models = codexVisibleModels(reported)
    if (models.length > 0) {
      const bundled = await query(['debug', 'models', '--bundled'])
      // The raw command strips catalogue provenance. Let Codex validate its own
      // account-scoped cache and treat indistinguishable bundled output as unavailable.
      if (Array.isArray(bundled?.models) && !isDeepStrictEqual(reported.models, bundled.models)) {
        return models
      }
    }
  } catch (error) {
    if (process.env.OMNIMUX_DEBUG) {
      console.debug('[omnimux] codex debug models probe failed:', error?.code || error?.name || 'error')
    }
  }
  return fetchCodexAccountModels(command, options)
}

const CLI_PROBES = {
  claude: probeClaudeCliModels,
  kimi: probeKimiCliModels,
}

const EMPTY_AGENT_DETAILS = Object.freeze({ models: Object.freeze([]), authState: 'unknown' })
const MISSING_AGENT = Object.freeze({ installed: false, version: '' })

async function probeAgentDetails(id, options = {}) {
  const command = options.command || await resolveVerifiedAgentCliCommand(id, options)
  if (!command) return EMPTY_AGENT_DETAILS
  const acp = getAcpAgent(id)
  if (acp) return probeAcpCliSession({ ...command, signal: options.signal, spawnProcess: options.spawnProcess }, acp)
  const models = id === 'codex' ? await probeCodexCliModels(command, options)
    : Object.hasOwn(CLI_PROBES, id) ? await CLI_PROBES[id](command) : []
  return { models, authState: 'unknown' }
}

export async function probeAgentModelsDetailed(id, options = {}) {
  return (await probeAgentDetails(id, options)).models
}

/** Share one model/auth probe across settings, local-account checks and chat. */
export function createAgentModelResolver({ now = Date.now, ttlMs = MODEL_CACHE_TTL_MS, probe = probeAgentDetails } = {}) {
  const cache = new Map()
  const pending = new Map()
  async function resolveDetails(id, options = {}) {
    const command = options.command || await resolveVerifiedAgentCliCommand(id, options)
    if (!command) return EMPTY_AGENT_DETAILS
    const key = launchContextKey(id, command)
    if (!options.refresh) {
      const inFlight = pending.get(key)
      if (inFlight) return inFlight
      const usesAcpAccount = getKnownAgent(id)?.auth?.kind === 'acp'
      const cached = usesAcpAccount && options.verifyAccount ? undefined : cache.get(key)
      const modelTtl = usesAcpAccount ? Math.min(ttlMs, ACP_ACCOUNT_CACHE_TTL_MS) : ttlMs
      if (cached && now() - cached.at < (cached.details.models.length ? modelTtl : PROBE_TIMEOUT_MS)) return cached.details
    }
    const operation = Promise.resolve().then(() => probe(id, { ...options, command })).then((result) => {
      const details = Array.isArray(result) ? { models: result, authState: 'unknown' } : result
      if (pending.get(key) === operation && !options.signal?.aborted) cache.set(key, { details, at: now() })
      return details
    }).finally(() => {
      if (pending.get(key) === operation) pending.delete(key)
    })
    pending.set(key, operation)
    return operation
  }
  async function peekDetails(id, options = {}) {
    const command = options.command || await resolveVerifiedAgentCliCommand(id, options)
    if (!command) return null
    const cached = cache.get(launchContextKey(id, command))
    if (!cached) return null
    const usesAcpAccount = getKnownAgent(id)?.auth?.kind === 'acp'
    const maxAgeMs = Number.isFinite(options.maxAgeMs) && options.maxAgeMs > 0
      ? options.maxAgeMs
      : usesAcpAccount
        ? Math.min(ttlMs, ACP_ACCOUNT_CACHE_TTL_MS)
        : (cached.details.models.length ? ttlMs : PROBE_TIMEOUT_MS)
    const effectiveMaxAge = cached.details.models.length ? maxAgeMs : Math.min(maxAgeMs, PROBE_TIMEOUT_MS)
    return now() - cached.at < effectiveMaxAge ? cached.details : null
  }
  return {
    resolveDetails,
    peekDetails,
    async resolve(id, options) {
      return (await resolveDetails(id, options)).models
    },
  }
}

const defaultModelResolver = createAgentModelResolver()

export function getAgentCliCatalog(id, options = {}) {
  return defaultModelResolver.resolve(id, options)
}

export function peekAgentCliDetails(id, options = {}) {
  return defaultModelResolver.peekDetails(id, options)
}

/** Return the vendor's sanitized ACP authentication verdict, without another model probe. */
export async function getAgentCliAccount(id, options = {}) {
  if (!getAcpAgent(id)) return 'unknown'
  return (await defaultModelResolver.resolveDetails(id, options)).authState
}

/** Whether one named binary answers --version. Legacy callers may supply their own execution stub. */
export function probeAgentBin(bin, run = execFileAsync, options = {}) {
  return probeAgentVersion(resolveCliLaunch(bin, options), run)
}

async function probeAgentVersion({ bin, env }, run, versionPattern) {
  try {
    const { stdout, stderr } = await run(bin, ['--version'], {
      timeout: PROBE_TIMEOUT_MS, maxBuffer: 64 * 1024, env, windowsHide: true,
    })
    const line = stripVTControlCharacters(String(stdout || stderr || '')).trim().split('\n')[0]?.trim() ?? ''
    if (versionPattern && !versionPattern.test(line)) return MISSING_AGENT
    return { installed: true, version: line.slice(0, 120) }
  } catch {
    return MISSING_AGENT
  }
}

/** File identity is part of model and version cache reuse, independent of a vendor's version string. */
function launchContextKey(id, command) {
  const { HOME, PATH, USERPROFILE, HOMEDRIVE, HOMEPATH } = command.env
  const profile = (getKnownAgent(id)?.profileEnv ?? []).map((name) => command.env[name])
  return JSON.stringify([id, command.bin, command.fingerprint, command.version, HOME, PATH, USERPROFILE, HOMEDRIVE, HOMEPATH, ...profile])
}

async function binaryFingerprint(bin, fsImpl) {
  if (!path.isAbsolute(bin) || typeof fsImpl.promises?.stat !== 'function') return ''
  try {
    const stat = await fsImpl.promises.stat(bin, { bigint: true })
    if (!stat.isFile()) return ''
    return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
  } catch {
    return ''
  }
}

async function probeResolvedAgentVersion(agent, command, run, fsImpl) {
  const fingerprint = await binaryFingerprint(command.bin, fsImpl)
  if (!fingerprint) return { probe: await probeAgentVersion(command, run, agent.versionPattern), fingerprint }

  let cache = versionCacheByRunner.get(run)
  if (!cache) {
    cache = new Map()
    versionCacheByRunner.set(run, cache)
  }
  const key = launchContextKey(agent.id, command)
  const entry = cache.get(key)
  if (entry?.fingerprint === fingerprint && entry.expiresAt > Date.now()) {
    return { probe: await entry.promise, fingerprint }
  }

  // Share verification across scan, auth, model catalog, and first execution.
  // A binary swap during --version cannot authorize the replacement.
  const next = { fingerprint, expiresAt: Infinity, promise: null }
  next.promise = (async () => {
    const probe = await probeAgentVersion(command, run, agent.versionPattern)
    if (await binaryFingerprint(command.bin, fsImpl) !== fingerprint) {
      if (cache.get(key) === next) cache.delete(key)
      return MISSING_AGENT
    }
    next.expiresAt = Date.now() + (probe.installed ? MODEL_CACHE_TTL_MS : PROBE_TIMEOUT_MS)
    return probe
  })()
  cache.delete(key)
  cache.set(key, next)
  if (cache.size > VERSION_CACHE_LIMIT) cache.delete(cache.keys().next().value)
  return { probe: await next.promise, fingerprint }
}

async function inspectLocalAgent(agent, run, options) {
  for (const candidate of [agent.bin, agent.alias].filter(Boolean)) {
    if (candidate !== agent.bin && options.binPath) continue
    const { binPath, bin, env } = resolveCliLaunch(candidate, options)
    if (agent.versionPattern && !path.isAbsolute(binPath)) continue
    if (candidate !== agent.bin && !agent.aliasTarget.test(path.basename(bin))) continue
    const command = { bin, env }
    const { probe, fingerprint } = await probeResolvedAgentVersion(agent, command, run, options.fsImpl ?? fs)
    if (!probe.installed) continue
    if (agent.versionPattern) {
      command.version = probe.version
      command.fingerprint = fingerprint
    }
    return { probe, command: binPath ? command : null }
  }
  return { probe: MISSING_AGENT, command: null }
}

/** Keep a new vendor alias on its own verified transport, even after a CLI self-update. */
export async function resolveVerifiedAgentCliCommand(id, options = {}) {
  const agent = getKnownAgent(id)
  if (!agent?.versionPattern) return resolveAgentCliCommand(id, options)
  return (await inspectLocalAgent(agent, options.run ?? execFileAsync, options)).command
}

/** Check the registered CLI identity and version using the ordinary launch resolution. */
export async function probeLocalAgent(id, run = execFileAsync, options = {}) {
  const agent = getKnownAgent(id)
  return agent ? (await inspectLocalAgent(agent, run, options)).probe : MISSING_AGENT
}

function buildScannedAgentRow(agent, probe, command, details, options = {}) {
  if (details === null) {
    return {
      id: agent.id,
      name: agent.name,
      installed: probe.installed,
      version: probe.version,
      models: [],
      modelEntries: [],
      modelsSource: 'pending',
    }
  }
  const { models = [], authState } = details
  return {
    id: agent.id,
    name: agent.name,
    installed: probe.installed,
    version: probe.version,
    models: models.map((model) => model.id),
    modelEntries: models,
    modelsSource: models.length ? 'live' : 'unavailable',
    ...(command && options.includeModels !== false && agent.auth?.kind === 'acp' && authState ? { cliAuthState: authState } : {}),
  }
}

/**
 * Probe one known CLI's install state, version, and model/ACP account details.
 * Normal on-demand reads reuse fresh ACP results within ACP_ACCOUNT_CACHE_TTL_MS
 * and coalesce concurrent probes started by background pre-warming.
 */
export async function scanLocalAgent(id, run = execFileAsync, options = {}) {
  const agent = getKnownAgent(id)
  if (!agent) return null
  const resolver = options.resolveModels ?? defaultModelResolver
  const { probe, command } = await inspectLocalAgent(agent, run, options)
  if (!command || options.includeModels === false) {
    return buildScannedAgentRow(agent, probe, command, EMPTY_AGENT_DETAILS, options)
  }
  const probeOptions = {
    command,
    cliVersion: probe.version,
    refresh: options.refresh === true,
    verifyAccount: options.refresh === true || options.verifyAccount === true,
    signal: options.signal,
    spawnProcess: options.spawnProcess,
  }
  const details = typeof resolver.resolveDetails === 'function'
    ? await resolver.resolveDetails(agent.id, probeOptions)
    : { models: await resolver.resolve(agent.id, probeOptions) }
  return buildScannedAgentRow(agent, probe, command, details, options)
}

/** Scan installed agents and return the model IDs their CLI makes available. */
export async function scanLocalAgents(run = execFileAsync, options = {}) {
  const resolver = options.resolveModels ?? defaultModelResolver
  const cachedOnly = options.modelsMode === 'cached'
  return Promise.all(KNOWN_AGENTS.map(async (agent) => {
    const { probe, command } = await inspectLocalAgent(agent, run, options)
    if (!command || options.includeModels === false) {
      return buildScannedAgentRow(agent, probe, command, EMPTY_AGENT_DETAILS, options)
    }
    if (cachedOnly) {
      // Explicit refresh in fast list mode returns pending so selected cards re-probe without blocking the grid.
      const details = options.refresh === true || typeof resolver.peekDetails !== 'function'
        ? null
        : await resolver.peekDetails(agent.id, {
            command,
            maxAgeMs: agent.auth?.kind === 'acp' ? ACP_DISPLAY_CACHE_TTL_MS : MODEL_CACHE_TTL_MS,
          })
      return buildScannedAgentRow(agent, probe, command, details, options)
    }
    const probeOptions = {
      command,
      cliVersion: probe.version,
      refresh: options.refresh === true,
      verifyAccount: options.verifyAccount ?? true,
      signal: options.signal,
      spawnProcess: options.spawnProcess,
    }
    const details = typeof resolver.resolveDetails === 'function'
      ? await resolver.resolveDetails(agent.id, probeOptions)
      : { models: await resolver.resolve(agent.id, probeOptions) }
    return buildScannedAgentRow(agent, probe, command, details, options)
  }))
}

/**
 * The one-shot text command for an agent: how the hub hands a prompt to it.
 * Kept declarative so each CLI's flags live in exactly one place. `--` ends
 * option parsing, so a prompt that starts with a dash is data, never a flag.
 * @param {string} id
 * @param {string} prompt
 * @param {string} [model]
 */
export function agentTextCommand(id, prompt, model = '') {
  const agent = getKnownAgent(id)
  if (!agent?.text) return null
  const args = [...agent.text.args]
  if (isSafeAgentModel(model)) args.push(agent.text.modelFlag, model.trim())
  args.push('--', prompt)
  return { bin: agent.bin, args }
}

/**
 * Run one text completion through the selected agent CLI. The agent's own
 * sign-in is the user's responsibility — a non-zero exit surfaces its error
 * text; the hub never retries it against the official route.
 * @param {{ id: string, prompt: string, model?: string, timeoutMs?: number, run?: Function }} input
 * @param {{ useQwenAcp?: boolean, system?: string, signal?: AbortSignal, spawnProcess?: typeof import('node:child_process').spawn }} [options]
 */
export async function runAgentText(
  { id, prompt, model = '', timeoutMs = 120000, run = execFileAsync, ...launchOptions },
  { useQwenAcp = false, system, signal, spawnProcess } = {},
) {
  const acp = getAcpAgent(id)
  const command = agentTextCommand(id, prompt, model)
  if (!command && !acp) {
    throw Object.assign(new Error(`unknown agent '${id}'`), { code: 'unknown-agent' })
  }
  const launch = await resolveVerifiedAgentCliCommand(id, { ...launchOptions, run, allowUnresolved: true })
  if (!launch) throw Object.assign(new Error('agent executable not found'), { code: 'agent-not-installed' })
  let cwd
  try {
    if (acp && (!command || (useQwenAcp && model))) {
      return await runAcpCliText({ ...launch, signal, spawnProcess }, acp, { model, prompt, system })
    }
    if (getKnownAgent(id).text?.isolatedWorkdir) cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'omnimux-codex-text-'))
    const execution = run(launch.bin, command.args, { timeout: timeoutMs, env: launch.env, cwd, signal })
    // Codex reads from piped stdin even when the prompt is already in argv.
    execution.child?.stdin?.end()
    const { stdout } = await execution
    const text = String(stdout ?? '').trim()
    if (!text) {
      throw Object.assign(new Error('agent produced no text'), { code: 'agent-empty' })
    }
    return text
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') throw error
    const detail = String(error?.stderr || error?.message || error).trim().slice(0, 300)
    throw Object.assign(new Error(`agent failed: ${detail || 'unknown'}`), { code: 'agent-failed' })
  } finally {
    if (cwd) {
      await fs.promises.rm(cwd, { recursive: true, force: true }).catch(() => {
        console.warn('[omnimux] could not remove the temporary CLI working directory')
      })
    }
  }
}
