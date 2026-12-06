/**
 * Lazy CLI discovery, credential-stripping `cleanEnv()`, isolated `probeEnv()`,
 * bounded probe execution, and cross-platform command launcher.
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, isAbsolute, join, normalize } from 'node:path'
import { ENGINES, isInjectedGitConfigEnvKey } from './engines.js'

const SEARCH_TTL_MS = 60_000
const DEFAULT_PROBE_TIMEOUT_MS = 5_000
const MAX_PROBE_BYTES = 1024 * 1024
const CMD_SAFE_RE = /^[\w\-.:/\\=@+,~ ]*$/u

const DROP_EXACT = new Set([
  'ACP_BACKEND',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'XAI_API_KEY',
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
])
const DROP_PREFIXES = Object.freeze([
  'OMNIMUX_',
  'DS_BOT_',
  'DSH_',
  'ANTIGRAVITY_',
  'AGY_',
  'DEEPSEEK_',
  'DYLD_',
])

function isDroppedEnvKey(key) {
  if (typeof key !== 'string') return false
  const upper = key.toUpperCase()
  if (DROP_EXACT.has(upper) || isInjectedGitConfigEnvKey(upper)) return true
  return DROP_PREFIXES.some(prefix => upper.startsWith(prefix))
}

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[discover]: ${msg}`, err?.message ?? err)
  }
}

let cachedDirs = { at: 0, dirs: null, priority: '' }

export function resetSearchDirCache() {
  cachedDirs = { at: 0, dirs: null, priority: '' }
}

export function refreshSearchDirs({ platform = process.platform, env = process.env, home = homedir(), force = false } = {}) {
  const customEnv = env !== process.env
  const customHome = home !== homedir()
  const useGlobalCache = !customEnv && !customHome && platform === process.platform
  const priorityRaw = typeof env.OMNIMUX_BOTS_LOCAL_CLI_DIRS === 'string' ? env.OMNIMUX_BOTS_LOCAL_CLI_DIRS.trim() : ''
  const now = Date.now()
  if (useGlobalCache && !force && cachedDirs.dirs && cachedDirs.priority === priorityRaw && now - cachedDirs.at < SEARCH_TTL_MS) {
    return cachedDirs.dirs
  }
  const seen = new Set()
  const dirs = []
  const addDir = (dir) => {
    if (typeof dir !== 'string') return
    const clean = dir.trim()
    if (!clean || !isAbsolute(clean)) return
    const key = platform === 'win32' ? clean.toLowerCase() : clean
    if (seen.has(key)) return
    seen.add(key)
    dirs.push(clean)
  }

  if (priorityRaw) {
    for (const part of priorityRaw.split(delimiter)) {
      addDir(part)
    }
  }
  for (const part of String(env.PATH ?? env.Path ?? '').split(delimiter)) {
    addDir(part)
  }

  if (!customEnv && !customHome && platform !== 'win32') {
    const shell = env.SHELL || '/bin/sh'
    try {
      const loginPath = execFileSync(shell, ['-lc', 'printf %s "$PATH"'], {
        env: cleanEnv({}, { baseEnv: env, searchDirs: [] }),
        timeout: 2_000,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      for (const part of loginPath.split(delimiter)) addDir(part)
    } catch (err) {
      debug('login shell PATH lookup failed; continuing with standard fallbacks', err)
    }
  }

  for (const rel of [
    '.local/bin',
    '.local/share/devin/cli/_versions/current/bin',
    '.opencode/bin',
    '.bun/bin',
    '.cargo/bin',
    '.npm-global/bin',
    'bin',
  ]) {
    addDir(join(home, rel))
  }

  if (!customEnv && !customHome) {
    if (platform === 'darwin') {
      addDir(join(home, 'Library', 'pnpm'))
      addDir('/opt/homebrew/bin')
      addDir('/usr/local/bin')
    } else if (platform === 'linux') {
      addDir(join(home, '.local', 'share', 'pnpm'))
      addDir('/usr/local/bin')
    } else if (platform === 'win32') {
      if (env.APPDATA) addDir(join(env.APPDATA, 'npm'))
      if (env.LOCALAPPDATA) addDir(join(env.LOCALAPPDATA, 'agy', 'bin'))
      addDir(join(home, 'scoop', 'shims'))
    }
  }

  const existing = dirs.filter((d) => {
    try {
      return existsSync(d)
    } catch (err) {
      debug('existsSync skipped', err)
      return false
    }
  })
  if (useGlobalCache) {
    cachedDirs = { at: now, dirs: existing, priority: priorityRaw }
  }
  return existing
}

export function cleanEnv(extra = {}, { baseEnv = process.env, platform = process.platform, searchDirs } = {}) {
  const out = {}
  let pathKey = 'PATH'
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue
    if (isDroppedEnvKey(key)) continue
    if (platform === 'win32' && key.toUpperCase() === 'PATH') pathKey = key
    out[key] = value
  }
  const dirs = searchDirs ?? refreshSearchDirs({ platform, env: baseEnv })
  if (dirs.length > 0) {
    out[pathKey] = dirs.join(delimiter)
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value === undefined || value === null) {
      delete out[key]
    } else {
      out[key] = String(value)
    }
  }
  return out
}

export function probeEnv(extra = {}, opts = {}) {
  const base = cleanEnv(extra, opts)
  if (!base.MISE_OFFLINE) base.MISE_OFFLINE = '1'
  return base
}

function defaultIsFile(targetPath) {
  try {
    return statSync(targetPath).isFile()
  } catch (err) {
    debug('statSync skipped', err)
    return false
  }
}

export function findExecutable(name, {
  platform = process.platform,
  env = process.env,
  home = homedir(),
  searchDirs,
  isFile = defaultIsFile,
} = {}) {
  if (typeof name !== 'string' || name.trim() === '') return undefined
  let candidate = name.trim()
  if (candidate === '~' || candidate.startsWith('~/') || candidate.startsWith('~\\')) {
    candidate = join(home, candidate.slice(2))
  }
  if (candidate.includes('/') || candidate.includes('\\')) {
    if (platform === 'win32' && !['.cmd', '.exe', '.bat', '.com'].includes(extname(candidate).toLowerCase())) {
      return undefined
    }
    return isFile(candidate) ? candidate : undefined
  }
  const dirs = searchDirs ?? refreshSearchDirs({ platform, env, home })
  const seen = new Set()
  const uniqueDirs = []
  for (const d of dirs) {
    if (!d || !isAbsolute(d)) continue
    const norm = platform === 'win32' ? normalize(d).toLowerCase() : normalize(d)
    if (seen.has(norm)) continue
    seen.add(norm)
    uniqueDirs.push(d)
  }
  const winExts = platform === 'win32'
    ? (['.cmd', '.exe', '.bat', '.com'].includes(extname(candidate).toLowerCase()) ? [''] : ['.cmd', '.exe', '.bat', '.com'])
    : ['']

  for (const dir of uniqueDirs) {
    for (const ext of winExts) {
      const full = join(dir, `${candidate}${ext}`)
      if (isFile(full)) return full
    }
  }
  return undefined
}

function parseWindowsShim(shimPath, readText) {
  let content
  try {
    content = readText(shimPath)
  } catch (err) {
    debug('windows shim read skipped', err)
    return undefined
  }
  const dir = dirname(shimPath)
  const resolvedBase = (target) => join(dir, target.replace(/%~?dp0[\\/]?/gi, '').replace(/["']/gu, ''))
  const nodeMatch = /node(?:\.exe)?["']?\s+["']?([^"\s*]+\.(?:mjs|cjs|js))["']?\s+%\*/i.exec(content)
  if (nodeMatch) {
    const script = resolvedBase(nodeMatch[1])
    if (existsSync(script)) {
      const localNode = join(dir, 'node.exe')
      return { file: existsSync(localNode) ? localNode : 'node.exe', prefixArgs: [script] }
    }
  }
  const exeMatch = /["']?(?:%~?dp0[\\/]?)([^"\s*]+\.exe)["']?\s+%\*/i.exec(content)
  if (exeMatch) {
    const exe = resolvedBase(exeMatch[1])
    if (existsSync(exe)) return { file: exe, prefixArgs: [] }
  }
  return undefined
}

export function launchOf(executable, args = [], {
  platform = process.platform,
  readFile = p => readFileSync(p, 'utf8'),
} = {}) {
  const safeArgs = Array.isArray(args) ? args.map(String) : []
  if (platform !== 'win32') {
    return { file: executable, args: safeArgs }
  }
  const ext = extname(executable).toLowerCase()
  if (ext !== '.cmd' && ext !== '.bat') {
    return { file: executable, args: safeArgs }
  }
  const unwrapped = parseWindowsShim(executable, readFile)
  if (unwrapped) {
    return { file: unwrapped.file, args: [...unwrapped.prefixArgs, ...safeArgs] }
  }
  const unsafe = [executable, ...safeArgs].some(item => !CMD_SAFE_RE.test(item))
  if (unsafe) {
    throw new Error(`OmniMux Bots cannot pass complex shell characters through Windows batch launcher: ${executable}`)
  }
  const quoteCmd = (val) => (val.includes(' ') ? `"${val}"` : val)
  const line = [executable, ...safeArgs].map(quoteCmd).join(' ')
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', line],
    windowsVerbatimArguments: true,
  }
}

export function terminateChild(child, { forceKillAfterMs = 5_000, processGroup = false, platform = process.platform } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    killer.on('error', () => {
      try { child.kill('SIGKILL') } catch (err) { debug('SIGKILL skipped after taskkill error', err) }
    })
    return
  }
  try {
    if (processGroup && child.pid > 1) process.kill(-child.pid, 'SIGTERM')
    else child.kill('SIGTERM')
  } catch (err) {
    debug('SIGTERM skipped', err)
    return
  }
  if (forceKillAfterMs <= 0) return
  const timer = setTimeout(() => {
    if (child.exitCode !== null || child.signalCode !== null) return
    try {
      if (processGroup && child.pid > 1) process.kill(-child.pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch (err) {
      debug('forced SIGKILL skipped', err)
    }
  }, forceKillAfterMs)
  timer.unref?.()
  const clear = () => clearTimeout(timer)
  child.once('exit', clear)
  child.once('close', clear)
  child.once('error', clear)
}

export function runProbeCommand(file, args = [], {
  env,
  cwd,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  forceKillAfterMs = 1_000,
  maxOutputBytes = MAX_PROBE_BYTES,
  signal,
  platform = process.platform,
} = {}) {
  if (signal?.aborted) {
    return Promise.resolve({ ok: false, code: null, stdout: '', stderr: 'aborted', timedOut: false })
  }
  const launch = launchOf(file, args, { platform })
  return new Promise((resolveRun) => {
    let settled = false
    let timedOut = false
    const stdoutChunks = []
    const stderrChunks = []
    let outBytes = 0
    let errBytes = 0
    let child
    let killTimer
    let pipeDestroyTimer

    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      clearTimeout(pipeDestroyTimer)
      signal?.removeEventListener('abort', onAbort)
      resolveRun({
        ...result,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      })
    }

    const abortRun = (markTimedOut) => {
      if (markTimedOut) timedOut = true
      terminateChild(child, { forceKillAfterMs, processGroup: platform !== 'win32', platform })
      pipeDestroyTimer = setTimeout(() => {
        try { child?.stdout?.destroy() } catch (err) { debug('stdout destroy skipped', err) }
        try { child?.stderr?.destroy() } catch (err) { debug('stderr destroy skipped', err) }
        done({ ok: false, code: null })
      }, forceKillAfterMs + 250)
      pipeDestroyTimer.unref?.()
    }

    const onAbort = () => abortRun(false)
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      child = spawn(launch.file, launch.args, {
        ...(cwd ? { cwd } : {}),
        env: env ?? probeEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: platform !== 'win32',
        windowsHide: true,
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      })
    } catch (err) {
      debug('probe spawn failed', err)
      done({ ok: false, code: null, error: err })
      return
    }

    if (timeoutMs > 0) {
      killTimer = setTimeout(() => abortRun(true), timeoutMs)
      killTimer.unref?.()
    }

    child.stdout?.on('data', (chunk) => {
      if (outBytes >= maxOutputBytes) return
      const slice = outBytes + chunk.length > maxOutputBytes ? chunk.subarray(0, maxOutputBytes - outBytes) : chunk
      stdoutChunks.push(slice)
      outBytes += slice.length
    })
    child.stderr?.on('data', (chunk) => {
      if (errBytes >= maxOutputBytes) return
      const slice = errBytes + chunk.length > maxOutputBytes ? chunk.subarray(0, maxOutputBytes - errBytes) : chunk
      stderrChunks.push(slice)
      errBytes += slice.length
    })
    child.once('error', (err) => done({ ok: false, code: null, error: err }))
    child.once('close', (code) => done({ ok: code === 0, code }))
  })
}

function readJsonHasAnyKey(filePath, keys = []) {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object') return false
    if (keys.length === 0) return Object.keys(data).length > 0
    return keys.some((k) => {
      const val = data[k]
      if (typeof val === 'string') return val.trim() !== ''
      if (val && typeof val === 'object') return Object.keys(val).length > 0
      return Boolean(val)
    })
  } catch (err) {
    debug('json credential read skipped', err)
    return false
  }
}

function readTomlHasTopLevelKey(filePath, keys = []) {
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/u)
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      if (trimmed.startsWith('[')) break
      for (const k of keys) {
        const m = new RegExp(`^${k}\\s*=\\s*(['"])(.+)\\1`, 'u').exec(trimmed)
        if (m && m[2].trim() !== '') return true
      }
    }
    return false
  } catch (err) {
    debug('toml credential read skipped', err)
    return false
  }
}

function platformAppDataDir(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support')
  if (platform === 'win32') return env.APPDATA || join(home, 'AppData', 'Roaming')
  return env.XDG_CONFIG_HOME || join(home, '.config')
}

export async function probeSignIn(executable, check, {
  extraEnv = {},
  isolated = false,
  timeoutMs = 6_000,
  signal,
  platform = process.platform,
  home = homedir(),
  runCommand = runProbeCommand,
} = {}) {
  if (!check || typeof check !== 'object') return null

  const evalFallback = async (fb) => {
    if (!fb) return null
    return probeSignIn(executable, fb, { extraEnv, isolated, timeoutMs, signal, platform, home, runCommand })
  }

  if (Array.isArray(check.args) && executable) {
    const res = await runCommand(executable, check.args, {
      env: probeEnv(extraEnv),
      timeoutMs,
      signal,
      platform,
    })
    const combined = `${res.stdout}\n${res.stderr}`.trim()
    if (check.jsonFlag && combined) {
      try {
        const parsed = JSON.parse(res.stdout.trim() || combined)
        if (typeof parsed?.[check.jsonFlag] === 'boolean') return parsed[check.jsonFlag]
      } catch (err) {
        debug('probe auth non-json output', err)
      }
    }
    if (check.okPattern) {
      if (check.okPattern.test(combined)) return true
      if (/not logged in|not signed in|logged out|unauthenticated/i.test(combined)) return false
    } else if (!res.timedOut && res.code !== null) {
      if (res.code === 0) return true
      if (res.code === 1 && !check.fallback) return false
    }
    if (check.fallback) return evalFallback(check.fallback)
    return null
  }

  if (check.type === 'macKeychain') {
    if (platform !== 'darwin' || isolated || !Array.isArray(check.services)) {
      return check.fallback ? evalFallback(check.fallback) : null
    }
    for (const service of check.services) {
      const res = await runCommand('/usr/bin/security', ['find-generic-password', '-s', service], {
        env: cleanEnv(),
        timeoutMs: Math.min(timeoutMs, 2_000),
        signal,
        platform,
      })
      if (res.ok) return true
    }
    return check.fallback ? evalFallback(check.fallback) : null
  }

  if (check.type === 'file') {
    let targetPath
    if (check.envDir) {
      const configuredDir = extraEnv?.[check.envDir]
      if (isolated) {
        if (!configuredDir) return null
        targetPath = join(configuredDir, ...check.parts.slice(1))
      } else {
        targetPath = configuredDir
          ? join(configuredDir, ...check.parts.slice(1))
          : join(home, ...check.parts)
      }
    } else {
      if (isolated) return null
      targetPath = join(home, ...check.parts)
    }
    if (existsSync(targetPath)) {
      if (Array.isArray(check.jsonKeys) && check.jsonKeys.length > 0) {
        if (readJsonHasAnyKey(targetPath, check.jsonKeys)) return true
      } else {
        return true
      }
    }
    return check.fallback ? evalFallback(check.fallback) : false
  }

  if (check.type === 'appDataFile' || check.type === 'platformFile') {
    if (isolated) return null
    const base = platformAppDataDir(platform, process.env, home)
    const targetPath = join(base, ...(check.parts ?? []))
    if (check.loggedOutMarker && existsSync(join(dirname(targetPath), check.loggedOutMarker))) {
      return false
    }
    if (existsSync(targetPath)) {
      if (Array.isArray(check.tomlKeys)) return readTomlHasTopLevelKey(targetPath, check.tomlKeys)
      return true
    }
    return check.fallback ? evalFallback(check.fallback) : false
  }

  return check.fallback ? evalFallback(check.fallback) : null
}

export async function probeVersion(executable, {
  timeoutMs = 3_000,
  signal,
  platform = process.platform,
  runCommand = runProbeCommand,
} = {}) {
  const res = await runCommand(executable, ['--version'], {
    env: probeEnv(),
    timeoutMs,
    signal,
    platform,
  })
  const text = `${res.stdout}\n${res.stderr}`.trim()
  if (!res.ok || !text) return undefined
  const line = text.split(/\r?\n/u).find(Boolean)?.trim() ?? ''
  const semver = /(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?|\d{4}\.\d{1,2}\.\d{1,2}(?:-[a-f\d]+)?)/u.exec(line)
  return { raw: line, short: semver ? semver[1] : line.slice(0, 32) }
}

export function scanBuiltInEngines({
  custom = [],
  profiles = [],
  finder = findExecutable,
  env = process.env,
  home = homedir(),
  searchDirs,
} = {}) {
  const dirs = Array.isArray(searchDirs) ? searchDirs : refreshSearchDirs({ env, home })
  const found = new Map()
  for (const spec of Object.values(ENGINES)) {
    const candidates = Array.isArray(spec.cmds) ? spec.cmds : [spec.cmd]
    let exe
    for (const cmd of candidates) {
      exe = finder(cmd, { env, home, searchDirs: dirs })
      if (exe) {
        try {
          exe = realpathSync(exe)
        } catch (err) {
          debug('realpath skipped', err)
        }
        break
      }
    }
    if (exe) {
      found.set(spec.id, { spec, executable: exe })
    }
  }
  const detectedProfiles = new Map()
  for (const prof of profiles) {
    if (!prof || !found.has(prof.baseRoute)) continue
    detectedProfiles.set(prof.route, {
      spec: ENGINES[prof.baseRoute],
      executable: found.get(prof.baseRoute).executable,
      profile: prof,
    })
  }
  const detectedCustom = new Map()
  for (const entry of custom) {
    if (!entry?.id || !entry?.command) continue
    const exe = finder(entry.command, { env, home, searchDirs: dirs })
    if (exe) {
      detectedCustom.set(entry.route ?? `local-acp-${entry.id}`, {
        spec: {
          id: entry.route ?? `local-acp-${entry.id}`,
          name: entry.name,
          kind: 'acp',
          cmd: entry.command,
          args: Array.isArray(entry.args) ? entry.args : [],
          custom: true,
        },
        executable: exe,
      })
    }
  }
  return { found, detectedProfiles, detectedCustom, dirs }
}
