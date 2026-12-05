import { execFile } from 'node:child_process'
import { isDeepStrictEqual, promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { probeClaudeCliModels, probeKimiCliModels } from './cli-subscription-models.js'
import { KIMI_CREDENTIAL_FILE } from './cli-credential-import.js'
import { probeQwenCliModels, runQwenCliText } from './qwen-cli.js'

const execFileAsync = promisify(execFile)

/**
 * Local agent CLIs the onboarding can offer. `bin` is the executable name as
 * it appears on PATH; nothing here is a dev-machine address or a fallback —
 * an agent that is not installed is simply not offered.
 *
 * `auth`, `login` and `update` are per-CLI capability descriptors, not guesses.
 * `auth` says how sign-in state is observed offline (a command whose exit code
 * answers it, or credential files whose non-secret keys do); `login` is the
 * command that starts an account sign-in, or null when the vendor no longer
 * offers one; `update` names the channel the binary actually came from — a CLI
 * whose install shape cannot be determined is never upgraded.
 */
export const KNOWN_AGENTS = Object.freeze([
  {
    id: 'claude',
    name: 'Claude Code',
    bin: 'claude',
    auth: Object.freeze({
      kind: 'command',
      command: Object.freeze({ bin: 'claude', args: Object.freeze(['auth', 'status']) }),
      jsonFlag: 'loggedIn',
    }),
    login: Object.freeze({ bin: 'claude', args: Object.freeze(['auth', 'login']) }),
    update: Object.freeze({ channel: 'npm', npmPackage: '@anthropic-ai/claude-code' }),
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    bin: 'codex',
    // `codex login status` prints nothing to stdout: the exit code is the answer.
    auth: Object.freeze({
      kind: 'command',
      command: Object.freeze({ bin: 'codex', args: Object.freeze(['login', 'status']) }),
    }),
    login: Object.freeze({ bin: 'codex', args: Object.freeze(['login']) }),
    update: Object.freeze({ channel: 'npm', npmPackage: '@openai/codex' }),
  },
  {
    id: 'kimi',
    name: 'Kimi CLI',
    bin: 'kimi',
    auth: Object.freeze({
      kind: 'file',
      paths: Object.freeze([KIMI_CREDENTIAL_FILE]),
      tokenKeys: Object.freeze(['access_token', 'refresh_token']),
    }),
    login: Object.freeze({ bin: 'kimi', args: Object.freeze(['login']) }),
    // Native install: npm ships a different artifact on a diverged version
    // train, so this CLI's own release ledger is the only truthful source.
    update: Object.freeze({
      channel: 'self',
      // `--yes` exists on newer builds; 0.34 ignores it. Without a TTY even
      // 0.34 only prints the manual command and exits 0.
      selfCommand: Object.freeze({ bin: 'kimi', args: Object.freeze(['upgrade', '--yes']) }),
      ledgerPath: '.kimi-code/updates/latest.json',
      ledgerVersionKey: 'latest',
      // 0.34.0's upgrade cannot install non-interactively: it prints the text
      // below and exits 0 without touching the binary. Re-run the official
      // installer (the same command Kimi's own native upgrade spawns).
      manualOnlyPattern: 'To update manually|Auto-update is not supported',
      fallbackCommand: Object.freeze({
        darwin: Object.freeze({ bin: 'bash', args: Object.freeze(['-c', 'set -o pipefail; curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash']) }),
        linux: Object.freeze({ bin: 'bash', args: Object.freeze(['-c', 'set -o pipefail; curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash']) }),
        win32: Object.freeze({ bin: 'powershell', args: Object.freeze(['-NoProfile', '-Command', 'irm https://code.kimi.com/kimi-code/install.ps1 | iex']) }),
      }),
    }),
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    bin: 'qwen',
    auth: Object.freeze({
      kind: 'config',
      path: '.qwen/settings.json',
      selectedTypePath: 'security.auth.selectedType',
      providersPath: 'modelProviders',
      envPath: 'env',
      // Default key variable per protocol; a model entry may override it with envKey.
      defaultEnvKeys: Object.freeze({
        openai: 'OPENAI_API_KEY',
        anthropic: 'ANTHROPIC_API_KEY',
        gemini: 'GEMINI_API_KEY',
        'vertex-ai': 'GOOGLE_API_KEY',
      }),
      // Qwen retired the account OAuth flow; keep reading its old store as a fallback.
      legacyPaths: Object.freeze(['.qwen/oauth_creds.json']),
      legacyTokenKeys: Object.freeze(['access_token']),
    }),
    // Qwen retired its account OAuth flow; there is no sign-in command to run.
    login: null,
    update: Object.freeze({ channel: 'npm', npmPackage: '@qwen-code/qwen-code' }),
  },
])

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
const CODEX_MODELS_MAX_BUFFER = 8 * 1024 * 1024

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
  const agent = KNOWN_AGENTS.find((candidate) => candidate.id === id)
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
    const name = typeof row.display_name === 'string' ? row.display_name.trim() : ''
    models.set(id.trim(), { id: id.trim(), ...(name ? { name } : {}) })
  }
  return [...models.values()]
}

/** Codex may return the bundled catalogue with exit 0 when online resolution fails. */
async function probeCodexCliModels({ bin, env }, { run = execFileAsync } = {}) {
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
    if (models.length === 0) return []
    const bundled = await query(['debug', 'models', '--bundled'])
    // The raw command strips catalogue provenance. Let Codex validate its own
    // account-scoped cache and treat indistinguishable bundled output as unavailable.
    return Array.isArray(bundled?.models) && !isDeepStrictEqual(reported.models, bundled.models) ? models : []
  } catch {
    // An older CLI or a failed query does not establish a model catalogue.
    return []
  }
}

const CLI_PROBES = {
  claude: probeClaudeCliModels,
  kimi: probeKimiCliModels,
  qwen: probeQwenCliModels,
}

export async function probeAgentModelsDetailed(id, options = {}) {
  const command = options.command || resolveAgentCliCommand(id, options)
  if (!command) return []
  if (id === 'codex') return probeCodexCliModels(command, options)
  return Object.hasOwn(CLI_PROBES, id) ? CLI_PROBES[id](command) : []
}

/** Share model probes across settings, CLI import and hosted native adapters. */
export function createAgentModelResolver({ now = Date.now, ttlMs = MODEL_CACHE_TTL_MS, probe = probeAgentModelsDetailed } = {}) {
  const cache = new Map()
  const pending = new Map()
  return {
    async resolve(id, options = {}) {
      const command = options.command || resolveAgentCliCommand(id, options)
      if (!command) return []
      const { HOME, CODEX_HOME, KIMI_CODE_HOME, CLAUDE_CONFIG_DIR } = command.env
      const key = JSON.stringify([id, command.bin, HOME, CODEX_HOME, KIMI_CODE_HOME, CLAUDE_CONFIG_DIR])
      if (!options.refresh) {
        const inFlight = pending.get(key)
        if (inFlight) return inFlight
        const cached = cache.get(key)
        if (cached && now() - cached.at < (cached.models.length ? ttlMs : PROBE_TIMEOUT_MS)) return cached.models
      }
      const operation = Promise.resolve().then(() => probe(id, { ...options, command })).then((models) => {
        if (pending.get(key) === operation) cache.set(key, { models, at: now() })
        return models
      }).finally(() => {
        if (pending.get(key) === operation) pending.delete(key)
      })
      pending.set(key, operation)
      return operation
    },
  }
}

const defaultModelResolver = createAgentModelResolver()

export function getAgentCliCatalog(id, options = {}) {
  return defaultModelResolver.resolve(id, options)
}

/**
 * Whether one binary answers `--version`. A missing binary, a timeout, or a
 * non-zero exit all mean "not available" — never a guess, never a fallback.
 * @param {string} bin
 * @param {(file: string, args: string[], opts: object) => Promise<{ stdout: string, stderr: string }>} [run]
 */
export function probeAgentBin(bin, run = execFileAsync, options = {}) {
  return probeAgentVersion(resolveCliLaunch(bin, options), run)
}

async function probeAgentVersion({ bin, env }, run) {
  try {
    const { stdout, stderr } = await run(bin, ['--version'], { timeout: PROBE_TIMEOUT_MS, env })
    const line = `${stdout || stderr || ''}`.trim().split('\n')[0] ?? ''
    return { installed: true, version: line.slice(0, 120) }
  } catch {
    return { installed: false, version: '' }
  }
}

/** Scan installed agents and return the model IDs their CLI makes available. */
export async function scanLocalAgents(run = execFileAsync, options = {}) {
  const resolver = options.resolveModels ?? defaultModelResolver
  return Promise.all(KNOWN_AGENTS.map(async (agent) => {
    const { binPath, bin, env } = resolveCliLaunch(agent.bin, options)
    const command = { bin, env }
    const probe = await probeAgentVersion(command, run)
    const models = probe.installed && binPath
      ? await resolver.resolve(agent.id, { command, refresh: options.refresh === true })
      : []
    return {
      id: agent.id,
      name: agent.name,
      installed: probe.installed,
      version: probe.version,
      models: models.map((model) => model.id),
      modelEntries: models,
      modelsSource: models.length ? 'live' : 'unavailable',
    }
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
  const chosenModel = isSafeAgentModel(model) ? model.trim() : ''
  switch (id) {
    case 'claude': {
      const args = ['-p', '--output-format', 'text']
      if (chosenModel) args.push('--model', chosenModel)
      args.push('--', prompt)
      return { bin: 'claude', args }
    }
    case 'codex': {
      const args = ['exec', '--skip-git-repo-check']
      if (chosenModel) args.push('-m', chosenModel)
      args.push('--', prompt)
      return { bin: 'codex', args }
    }
    case 'kimi': {
      const args = ['-p']
      if (chosenModel) args.push('-m', chosenModel)
      args.push('--', prompt)
      return { bin: 'kimi', args }
    }
    case 'qwen': {
      const args = ['-p']
      if (chosenModel) args.push('-m', chosenModel)
      args.push('--', prompt)
      return { bin: 'qwen', args }
    }
    default:
      return null
  }
}

/**
 * Run one text completion through the selected agent CLI. The agent's own
 * sign-in is the user's responsibility — a non-zero exit surfaces its error
 * text; the hub never retries it against the official route.
 * @param {{ id: string, prompt: string, model?: string, timeoutMs?: number, run?: Function }} input
 * @param {{ useQwenAcp?: boolean, system?: string, maxTokens?: number, signal?: AbortSignal, spawnProcess?: typeof import('node:child_process').spawn }} [options]
 */
export async function runAgentText(
  { id, prompt, model = '', timeoutMs = 120000, run = execFileAsync, ...launchOptions },
  { useQwenAcp = false, system, maxTokens, signal, spawnProcess } = {},
) {
  const command = agentTextCommand(id, prompt, model)
  if (!command) {
    throw Object.assign(new Error(`unknown agent '${id}'`), { code: 'unknown-agent' })
  }
  const launch = resolveAgentCliCommand(id, { ...launchOptions, allowUnresolved: true })
  let cwd
  try {
    if (useQwenAcp && id === 'qwen' && model) {
      return await runQwenCliText({ ...launch, signal, spawnProcess }, { model, prompt, system, maxTokens })
    }
    if (id === 'codex') cwd = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'omnimux-codex-text-'))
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
