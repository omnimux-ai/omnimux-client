import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFile, spawn } from 'node:child_process'
import { promisify, stripVTControlCharacters } from 'node:util'
import { getAgentCliAccount, resolveAgentCliCommand, resolveVerifiedAgentCliCommand } from './local.js'
import { CLI_PROFILE_ENV, getKnownAgent } from './cli-registry.js'
import { resolveKimiCodeHome } from './cli-credential-import.js'

const execFileAsync = promisify(execFile)

const AUTH_TIMEOUT_MS = 5000
const LOGIN_OPEN_TIMEOUT_MS = 10000

/** Argument values handed to a spawned CLI must never carry shell syntax. */
const UNSAFE_ARG = /[^a-zA-Z0-9._:@/=-]/

/**
 * Sign-in state of a local agent CLI. `unknown` is a first-class answer: it
 * means this machine could not be asked, and callers must not render it as
 * "signed out". Only `signed-out` justifies offering a sign-in action.
 * @typedef {{ state: 'signed-in'|'signed-out'|'unknown', method: 'command'|'file'|'acp'|'none' }} AgentAuth
 */

/** @type {AgentAuth} */
export const AUTH_UNKNOWN = Object.freeze({ state: 'unknown', method: 'none' })

/** @param {unknown} source @param {string} dotted */
function readDotted(source, dotted) {
  if (!source || typeof source !== 'object') return undefined
  return String(dotted).split('.').reduce((acc, part) => (
    acc && typeof acc === 'object' ? acc[part] : undefined
  ), source)
}

/** @param {string} raw */
function parseJsonObject(raw) {
  try {
    const parsed = JSON.parse(String(raw || ''))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Expand one credential pattern to the files that exist. `dir/*.json` means
 * "every JSON in that directory" — an empty result is a real "nothing stored".
 * @param {string} pattern
 * @param {string} home
 * @param {typeof fs} fsImpl
 * @returns {string[]}
 */
function listCredentialFiles(pattern, home, fsImpl) {
  const raw = String(pattern || '')
  if (!raw) return []
  const expanded = path.isAbsolute(raw) ? raw : path.join(home, raw)
  if (!expanded.endsWith('/*.json')) {
    try {
      return fsImpl.existsSync(expanded) ? [expanded] : []
    } catch {
      return []
    }
  }
  const dir = expanded.slice(0, -'/*.json'.length)
  try {
    return fsImpl.readdirSync(dir)
      .filter((name) => String(name).endsWith('.json'))
      .sort()
      .map((name) => path.join(dir, name))
  } catch {
    return []
  }
}

/**
 * Ask the CLI itself. Exit code 1 is the vendor's "not signed in"; anything
 * else that is not a clean exit (spawn failure, timeout, unexpected code)
 * stays `unknown` rather than being downgraded to `signed-out`.
 * @param {string} id
 * @param {{ command: { bin: string, args: string[] }, jsonFlag?: string, statusOutput?: string }} spec
 * @param {{ run?: Function, timeoutMs?: number }} options
 * @returns {Promise<AgentAuth>}
 */
async function probeByCommand(id, spec, options) {
  const run = typeof options.run === 'function' ? options.run : execFileAsync
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : AUTH_TIMEOUT_MS
  const method = /** @type {'command'} */ ('command')
  const launch = await resolveVerifiedAgentCliCommand(id, { ...options, allowUnresolved: true })
  if (!launch) return { state: 'unknown', method }
  try {
    const { stdout, stderr } = await run(launch.bin, [...spec.command.args], {
      timeout: timeoutMs, maxBuffer: 64 * 1024, env: launch.env, windowsHide: true,
    })
    if (spec.statusOutput === 'cursor') return { state: cursorStatus(stdout, stderr, 0), method }
    const flag = typeof spec.jsonFlag === 'string' ? spec.jsonFlag : ''
    const parsed = flag ? parseJsonObject(stdout) : null
    return { state: parsed?.[flag] === false ? 'signed-out' : 'signed-in', method }
  } catch (error) {
    if (spec.statusOutput === 'cursor') {
      return { state: cursorStatus(error?.stdout, error?.stderr, error?.code), method }
    }
    return { state: Number(error?.code) === 1 ? 'signed-out' : 'unknown', method }
  }
}

/** Cursor prints an account verdict. A zero exit or the email alone is not the verdict. */
function cursorStatus(stdout, stderr, code) {
  if (code !== 0 && code !== 1) return 'unknown'
  const output = stripVTControlCharacters([stdout, stderr].filter((value) => typeof value === 'string').join('\n'))
  const positive = /^\s*(?:[✓✔]\s*)?(?:Logged|Signed) in(?:\s+(?:as|using|with)\b[^\r\n]*)?\s*\.?\s*$/im.test(output)
  const negative = /^\s*(?:[✗✕]\s*)?(?:You are\s+)?Not (?:logged|signed) in\b/im.test(output)
  if (positive === negative) return 'unknown'
  if (negative) return 'signed-out'
  return code === 0 ? 'signed-in' : 'unknown'
}

/**
 * Read the CLI's own credential store. Only key names and emptiness are
 * inspected — token values are never copied, returned or logged.
 * @param {{ paths?: string[], tokenKeys?: string[] }} spec
 * @param {{ home?: string, fsImpl?: typeof fs }} options
 * @returns {Promise<AgentAuth>}
 */
async function probeByFile(spec, options) {
  const fsImpl = options.fsImpl || fs
  const home = options.home || os.homedir()
  const method = /** @type {'file'} */ ('file')
  const patterns = Array.isArray(spec.paths) ? spec.paths : []
  const files = patterns.flatMap((pattern) => listCredentialFiles(pattern, home, fsImpl))
  if (files.length === 0) return { state: 'signed-out', method }
  const keys = Array.isArray(spec.tokenKeys) ? spec.tokenKeys.filter((key) => typeof key === 'string') : []
  let parsedAny = false
  for (const file of files) {
    let data = null
    try {
      data = parseJsonObject(fsImpl.readFileSync(file, 'utf8'))
    } catch {
      data = null
    }
    if (!data) continue
    parsedAny = true
    if (keys.length === 0) return { state: 'signed-in', method }
    const complete = keys.every((key) => {
      const value = readDotted(data, key)
      return typeof value === 'string' && value.trim() !== ''
    })
    if (complete) return { state: 'signed-in', method }
  }
  return { state: parsedAny ? 'signed-out' : 'unknown', method }
}

/**
 * A settings-declared sign-in: the CLI records which protocol it uses, and the
 * key lives either in its own env layer or in the process environment. Only
 * names and emptiness are inspected; values never leave this function.
 * @param {{
 *   paths?: string[],
 *   path?: string,
 *   selectedTypePath?: string,
 *   providersPath?: string,
 *   envPath?: string,
 *   defaultEnvKeys?: Record<string, string>,
 *   legacyPaths?: string[],
 *   legacyTokenKeys?: string[],
 * }} spec
 * @param {{ home?: string, fsImpl?: typeof fs, env?: Record<string, string|undefined> }} options
 * @returns {Promise<AgentAuth>}
 */
async function probeByConfig(spec, options) {
  const fsImpl = options.fsImpl || fs
  const env = options.env || process.env
  const home = options.home || env.HOME || os.homedir()
  const method = /** @type {'file'} */ ('file')
  const legacy = await probeByFile({ paths: spec.legacyPaths, tokenKeys: spec.legacyTokenKeys }, { fsImpl, home })
  const settingsPath = spec.path
    ? (path.isAbsolute(spec.path) ? spec.path : path.join(home, spec.path))
    : ''
  if (!settingsPath) return legacy
  let present = false
  try {
    present = fsImpl.existsSync(settingsPath)
  } catch {
    present = false
  }
  if (!present) return legacy
  let settings = null
  try {
    settings = parseJsonObject(fsImpl.readFileSync(settingsPath, 'utf8'))
  } catch {
    settings = null
  }
  if (!settings) return { state: 'unknown', method }
  const rawType = readDotted(settings, spec.selectedTypePath)
  const selectedType = typeof rawType === 'string' ? rawType.trim() : ''
  const providers = readDotted(settings, spec.providersPath)
  const providerIds = providers && typeof providers === 'object' && !Array.isArray(providers)
    ? Object.keys(providers).filter((id) => Array.isArray(providers[id]) && providers[id].length > 0)
    : []
  const envLayer = readDotted(settings, spec.envPath)
  const declaredKeys = configEnvKeys(spec, settings, selectedType)
  const keyVisible = declaredKeys.some((key) => (
    (envLayer && typeof envLayer === 'object' && isNonEmptyString(envLayer[key]))
    || isNonEmptyString(env[key])
  ))
  if (keyVisible) return { state: 'signed-in', method }
  if (legacy.state === 'signed-in') return { state: 'signed-in', method }
  // A model list or a chosen protocol is configured but no key is visible from
  // here; the user's shell may hold it, so this is not proof of being signed out.
  if (selectedType || providerIds.length > 0) return { state: 'unknown', method }
  return { state: 'signed-out', method }
}

/** @param {unknown} value */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * Every environment variable name this settings document could read a key
 * from: each model entry's explicit `envKey`, else its provider's default.
 * @param {{ providersPath?: string, defaultEnvKeys?: Record<string, string> }} spec
 * @param {object} settings
 * @param {string} selectedType
 * @returns {string[]}
 */
function configEnvKeys(spec, settings, selectedType) {
  const defaults = spec.defaultEnvKeys && typeof spec.defaultEnvKeys === 'object' ? spec.defaultEnvKeys : {}
  const keys = []
  const providers = readDotted(settings, spec.providersPath)
  const addProvider = (providerId, list) => {
    if (!Array.isArray(list)) return
    for (const entry of list) {
      const explicit = entry && typeof entry === 'object' ? entry.envKey : ''
      if (isNonEmptyString(explicit)) keys.push(explicit.trim())
      else if (typeof defaults[providerId] === 'string') keys.push(defaults[providerId])
    }
  }
  const providerList = selectedType && providers && typeof providers === 'object' && !Array.isArray(providers)
    ? providers[selectedType]
    : undefined
  const hasSelectedList = Array.isArray(providerList) && providerList.length > 0
  if (providers && typeof providers === 'object' && !Array.isArray(providers)) {
    // A chosen protocol narrows the search to its own provider: a key that
    // belongs to some other provider must not make this one look signed in.
    if (selectedType) addProvider(selectedType, providerList)
    else for (const [providerId, list] of Object.entries(providers)) addProvider(providerId, list)
  }
  // The protocol default is only a real source when the protocol has no model
  // list of its own; entries that declare an envKey use exactly that variable.
  if (selectedType && !hasSelectedList && typeof defaults[selectedType] === 'string') keys.push(defaults[selectedType])
  return [...new Set(keys.filter(Boolean))]
}

/**
 * Observe the vendor CLI's own sign-in verdict without importing credentials.
 * @param {string} id
 * @param {{ run?: Function, home?: string, fsImpl?: typeof fs, env?: Record<string, string|undefined>, timeoutMs?: number }} [options]
 * @returns {Promise<AgentAuth>}
 */
export async function probeAgentAuth(id, options = {}) {
  const agent = getKnownAgent(id)
  if (!agent || !agent.auth) return { ...AUTH_UNKNOWN }
  const spec = agent.auth
  if (spec.kind === 'command' && spec.command) return probeByCommand(agent.id, spec, options)
  if (spec.kind === 'acp') return { state: await getAgentCliAccount(agent.id, options), method: 'acp' }
  if (agent.id === 'kimi') {
    const env = options.env || process.env
    const home = resolveKimiCodeHome(options.home || env.HOME || os.homedir(), env)
    return path.isAbsolute(home) ? probeByFile(spec, { ...options, home }) : { state: 'unknown', method: 'file' }
  }
  if (spec.kind === 'file') return probeByFile(spec, options)
  if (spec.kind === 'config') return probeByConfig(spec, options)
  return { ...AUTH_UNKNOWN }
}

/** @param {{ bin: string, args: string[] }} command */
function commandParts(command) {
  const bin = String(command?.bin || '')
  const args = Array.isArray(command?.args) ? command.args.map((arg) => String(arg)) : []
  if (!bin || UNSAFE_ARG.test(bin)) return null
  if (args.some((arg) => UNSAFE_ARG.test(arg))) return null
  return { bin, args }
}

function quoteShell(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'"
}

function loginProfileEnv(env) {
  return Object.fromEntries(CLI_PROFILE_ENV.filter((key) => typeof env[key] === 'string').map((key) => [key, env[key]]))
}

/**
 * A macOS Terminal fallback using the same resolved CLI, PATH and profile.
 * @param {{ name: string, id: string, login: { bin: string, args: string[] } }} agent
 */
export function buildLoginScript(agent, launch = resolveAgentCliCommand(agent.id, { allowUnresolved: true })) {
  const parts = commandParts(agent.login)
  if (!parts || !launch) return ''
  const { HOME: home, PATH: launchPath } = launch.env
  const profileEnv = loginProfileEnv(launch.env)
  const invocation = [quoteShell(launch.bin), ...parts.args].join(' ')
  return [
    '#!/bin/sh',
    '# OmniMux: 在本窗口完成账号登录，完成后回到设置面板。',
    'export HOME=' + quoteShell(home),
    'export PATH=' + quoteShell(launchPath),
    ...CLI_PROFILE_ENV.map((key) => Object.hasOwn(profileEnv, key) ? 'export ' + key + '=' + quoteShell(profileEnv[key]) : 'unset ' + key),
    'cd ' + quoteShell(home) + ' || exit 1',
    `echo "正在登录 ${agent.name} …"`,
    invocation,
    'status=$?',
    'echo ""',
    'if [ "$status" -eq 0 ]; then',
    '  echo "登录流程已结束，可以关闭此窗口。"',
    'else',
    '  echo "登录未完成（退出码 $status），可在此窗口重试。"',
    'fi',
    '',
  ].join('\n')
}

function quotePowerShell(value) {
  return "'" + String(value).replace(/['\u2018-\u201b]/gu, '$&$&') + "'"
}

function manualLoginCommand(agent, launch, parts, platform) {
  const profileVariables = agent.profileEnv ?? []
  const keys = ['HOME', 'PATH', ...(platform === 'win32' ? ['USERPROFILE', 'HOMEDRIVE', 'HOMEPATH'] : []), ...profileVariables]
  const entries = keys.map((name) => [name, launch.env[name]])
  if (platform !== 'win32') {
    // A subshell keeps profile, environment and working directory changes local.
    const setup = entries.map(([name, value]) => typeof value === 'string'
      ? 'export ' + name + '=' + quoteShell(value)
      : 'unset ' + name)
    const invocation = [launch.bin, ...parts.args].map(quoteShell).join(' ')
    return '( ' + setup.join('; ') + '; cd ' + quoteShell(launch.env.HOME) + ' && ' + invocation + ' )'
  }

  // PowerShell script blocks share the process environment. Restore the exact
  // previous values and location even when the vendor login is interrupted.
  const values = entries.map(([name, value]) => quotePowerShell(name) + ' = '
    + (typeof value === 'string' ? quotePowerShell(value) : '$null'))
  const invocation = [launch.bin, ...parts.args].map(quotePowerShell).join(' ')
  return [
    '& { $launchEnv = @{ ' + values.join('; ') + ' }; $saved = @{};',
    'function Set-LoginEnv($name, $value) { $target = \'Env:\' + $name;',
    'if ($null -eq $value) { Remove-Item -LiteralPath $target -ErrorAction SilentlyContinue }',
    'else { Set-Item -LiteralPath $target -Value $value -ErrorAction Stop } };',
    'try { foreach ($name in $launchEnv.Keys) {',
    '$saved[$name] = [Environment]::GetEnvironmentVariable($name, \'Process\');',
    'Set-LoginEnv $name $launchEnv[$name] };',
    'Push-Location -LiteralPath ' + quotePowerShell(launch.env.HOME) + ' -ErrorAction Stop;',
    'try { & ' + invocation + ' } finally { Pop-Location }',
    '} finally { foreach ($name in $saved.Keys) { Set-LoginEnv $name $saved[$name] } } }',
  ].join(' ')
}

/**
 * Start one CLI's account sign-in. By default it runs in a detached background
 * pseudo-terminal so the browser/device hand-off works without opening
 * Terminal.app; pass `mode: 'terminal'` (or set OMNIMUX_CLI_LOGIN_MODE=terminal)
 * to use the visible Terminal fallback.
 * @param {string} id
 * @param {{ platform?: string, mode?: 'background'|'terminal', home?: string, env?: Record<string, string|undefined>, run?: Function, spawnImpl?: Function, fsImpl?: typeof fs, scriptDir?: string }} [options]
 * @returns {Promise<{ ok: true, launched: true, mode: 'terminal'|'background', logPath?: string } | { ok: false, error: string, manualCommand?: string }>}
 */
export async function launchAgentLogin(id, options = {}) {
  const agent = getKnownAgent(id)
  if (!agent) return { ok: false, error: 'unknown-agent' }
  if (!agent.login) return { ok: false, error: 'login-unsupported' }
  const platform = options.platform || process.platform
  if (platform !== 'darwin' && agent.login.mode !== 'terminal') return { ok: false, error: 'unsupported-platform' }
  const parts = commandParts(agent.login)
  if (!parts) return { ok: false, error: 'login-unsupported' }
  const launch = await resolveVerifiedAgentCliCommand(agent.id, { ...options, allowUnresolved: true })
  if (!launch) return { ok: false, error: 'agent-not-installed' }
  if (platform !== 'darwin') return { ok: false, error: 'unsupported-platform', manualCommand: manualLoginCommand(agent, launch, parts, platform) }
  const mode = agent.login.mode === 'terminal' || options.mode === 'terminal' || process.env.OMNIMUX_CLI_LOGIN_MODE === 'terminal'
    ? 'terminal'
    : 'background'
  const fsImpl = options.fsImpl || fs
  const home = launch.env.HOME
  const scriptDir = options.scriptDir || path.join(os.tmpdir(), 'omnimux-agent-login')

  if (mode === 'terminal') {
    const script = buildLoginScript(agent, launch)
    if (!script) return { ok: false, error: 'login-unsupported' }
    const scriptPath = path.join(scriptDir, `omnimux-${agent.id}-login.command`)
    let prepared = true
    try {
      fsImpl.mkdirSync(scriptDir, { recursive: true })
      fsImpl.writeFileSync(scriptPath, script, { mode: 0o700 })
    } catch {
      prepared = false
    }
    if (!prepared) return { ok: false, error: 'launch-failed' }
    const run = typeof options.run === 'function' ? options.run : execFileAsync
    let opened = true
    try {
      await run('open', ['-a', 'Terminal', scriptPath], { timeout: LOGIN_OPEN_TIMEOUT_MS })
    } catch {
      opened = false
    }
    if (!opened) return { ok: false, error: 'launch-failed' }
    return { ok: true, launched: true, mode: 'terminal' }
  }

  // Background PTY: the CLI still sees a terminal (so its browser/device
  // hand-off works) but no Terminal.app window is opened. `script` allocates
  // the pseudo-terminal; the child is detached from the Host lifetime.
  const logPath = path.join(scriptDir, `omnimux-${agent.id}-login.log`)
  const spawnImpl = typeof options.spawnImpl === 'function' ? options.spawnImpl : spawn
  const safeEnv = {
    HOME: home,
    PATH: launch.env.PATH,
    TERM: 'xterm-256color',
    ...loginProfileEnv(launch.env),
  }
  for (const key of ['USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE']) {
    if (launch.env[key]) safeEnv[key] = launch.env[key]
  }
  try {
    fsImpl.mkdirSync(scriptDir, { recursive: true, mode: 0o700 })
    const fd = fsImpl.openSync(logPath, 'a', 0o600)
    let child
    try {
      child = spawnImpl('/usr/bin/script', ['-q', '/dev/null', launch.bin, ...parts.args], {
        cwd: home,
        env: safeEnv,
        detached: true,
        stdio: ['ignore', fd, fd],
      })
    } finally {
      fsImpl.closeSync(fd)
    }
    if (child && typeof child.on === 'function') child.on('error', () => {})
    if (child && typeof child.once === 'function') {
      const earlyFailure = await new Promise((resolve) => {
        let done = false
        const settle = (value) => { if (!done) { done = true; resolve(value) } }
        child.once('error', (error) => settle(error))
        child.once('exit', (code) => { if (code !== 0) settle(new Error(`exit ${code}`)) })
        setTimeout(() => settle(null), 800)
      })
      if (earlyFailure) return { ok: false, error: 'launch-failed' }
    }
    if (child && typeof child.unref === 'function') child.unref()
    return { ok: true, launched: true, mode: 'background', logPath }
  } catch {
    return { ok: false, error: 'launch-failed' }
  }
}
