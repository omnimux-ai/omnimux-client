/**
 * Lazy CLI discovery, credential-stripping `cleanEnv()`, isolated `probeEnv()`,
 * bounded probe execution, and cross-platform command launcher.
 */
import { execFileSync, spawn } from 'node:child_process'
import { constants as fsConstants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { open as fspOpen } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, extname, isAbsolute, join, normalize, posix, win32 } from 'node:path'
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
    '.mimocode/bin',
    '.qoder-cn/bin',
    '.qoder-cn/entry',
    '.hermes/bin',
    '.muse/bin',
    '.zcode/bin',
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

const CODEX_CONFIG_MAX_BYTES = 256 * 1024
const CODEX_BUILTIN_PROVIDERS = new Set(['oss', 'ollama', 'lmstudio'])

const isAbsoluteFor = (value, platform) => (platform === 'win32' ? win32.isAbsolute(value) : (posix.isAbsolute(value) || isAbsolute(value)))

function findEnvKey(env, upperName) {
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upperName) return key
  }
  return undefined
}

function rawEnvValue(env, name, platform) {
  if (env === undefined || env === null || name === undefined) return ''
  const key = platform === 'win32' ? findEnvKey(env, name.toUpperCase()) : name
  return key === undefined ? '' : String(env[key] ?? '')
}

const envValue = (env, name, platform) => rawEnvValue(env, name, platform).trim()

function isTomlBareKeyChar(ch) {
  return typeof ch === 'string' && /[A-Za-z0-9_-]/u.test(ch)
}

function decodeTomlEscape(text, index) {
  const next = text[index + 1]
  switch (next) {
    case 'b': return { value: '\b', end: index + 2 }
    case 't': return { value: '\t', end: index + 2 }
    case 'n': return { value: '\n', end: index + 2 }
    case 'f': return { value: '\f', end: index + 2 }
    case 'r': return { value: '\r', end: index + 2 }
    case 'e': return { value: '\x1b', end: index + 2 }
    case '"': return { value: '"', end: index + 2 }
    case '\\': return { value: '\\', end: index + 2 }
    case 'x': {
      const hex = text.slice(index + 2, index + 4)
      if (hex.length !== 2 || !/^[0-9A-Fa-f]{2}$/u.test(hex)) return undefined
      return { value: String.fromCodePoint(Number.parseInt(hex, 16)), end: index + 4 }
    }
    case 'u':
    case 'U': {
      const length = next === 'u' ? 4 : 8
      const hex = text.slice(index + 2, index + 2 + length)
      if (hex.length !== length || !/^[0-9A-Fa-f]+$/u.test(hex)) return undefined
      const codePoint = Number.parseInt(hex, 16)
      if (codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) return undefined
      return { value: String.fromCodePoint(codePoint), end: index + 2 + length }
    }
    default: return undefined
  }
}

function parseTomlStringAt(text, start) {
  const len = text.length
  const quote = text[start]
  if (quote === '"' && text.startsWith('"""', start)) {
    let i = start + 3
    if (text[i] === '\r' && text[i + 1] === '\n') i += 2
    else if (text[i] === '\n') i += 1
    let out = ''
    while (i < len) {
      if (text[i] === '"') {
        let run = 0
        while (text[i + run] === '"') run += 1
        if (run >= 3) {
          if (run > 5) return undefined
          return { value: out + '"'.repeat(run - 3), end: i + run }
        }
        out += '"'.repeat(run)
        i += run
        continue
      }
      if (text[i] === '\\') {
        if (text[i + 1] === undefined) return undefined
        let look = i + 1
        while (look < len && (text[look] === ' ' || text[look] === '\t')) look += 1
        if (look < len && (text[look] === '\n' || (text[look] === '\r' && text[look + 1] === '\n'))) {
          i = text[look] === '\r' ? look + 2 : look + 1
          while (i < len) {
            const ch = text[i]
            if (ch === ' ' || ch === '\t' || ch === '\n') { i += 1; continue }
            if (ch === '\r') {
              if (text[i + 1] !== '\n') return undefined
              i += 2
              continue
            }
            break
          }
          continue
        }
        const decoded = decodeTomlEscape(text, i)
        if (decoded === undefined) return undefined
        out += decoded.value
        i = decoded.end
        continue
      }
      if (text[i] === '\r') {
        if (text[i + 1] !== '\n') return undefined
        out += '\n'
        i += 2
        continue
      }
      out += text[i]
      i += 1
    }
    return undefined
  }
  if (quote === "'" && text.startsWith("'''", start)) {
    let i = start + 3
    if (text[i] === '\r' && text[i + 1] === '\n') i += 2
    else if (text[i] === '\n') i += 1
    let out = ''
    while (i < len) {
      if (text[i] === "'") {
        let run = 0
        while (text[i + run] === "'") run += 1
        if (run >= 3) {
          if (run > 5) return undefined
          return { value: out + "'".repeat(run - 3), end: i + run }
        }
        out += "'".repeat(run)
        i += run
        continue
      }
      if (text[i] === '\r') {
        if (text[i + 1] !== '\n') return undefined
        out += '\n'
        i += 2
        continue
      }
      out += text[i]
      i += 1
    }
    return undefined
  }
  if (quote === '"') {
    let i = start + 1
    let out = ''
    while (i < len) {
      const ch = text[i]
      if (ch === '\n' || ch === '\r') return undefined
      if (ch === '"') return { value: out, end: i + 1 }
      if (ch === '\\') {
        const decoded = decodeTomlEscape(text, i)
        if (decoded === undefined) return undefined
        out += decoded.value
        i = decoded.end
        continue
      }
      out += ch
      i += 1
    }
    return undefined
  }
  if (quote === "'") {
    const end = text.indexOf("'", start + 1)
    if (end === -1) return undefined
    const value = text.slice(start + 1, end)
    if (value.includes('\n') || value.includes('\r')) return undefined
    return { value, end: end + 1 }
  }
  return undefined
}

function parseTomlKeyPath(text, start) {
  const len = text.length
  let i = start
  const path = []
  while (true) {
    while (i < len && (text[i] === ' ' || text[i] === '\t')) i += 1
    if (i >= len) return undefined
    if (text[i] === '"' || text[i] === "'") {
      const parsed = parseTomlStringAt(text, i)
      if (parsed === undefined) return undefined
      path.push(parsed.value)
      i = parsed.end
    } else {
      let end = i
      while (end < len && isTomlBareKeyChar(text[end])) end += 1
      if (end === i) return undefined
      path.push(text.slice(i, end))
      i = end
    }
    while (i < len && (text[i] === ' ' || text[i] === '\t')) i += 1
    if (text[i] === '.') { i += 1; continue }
    return { path, end: i }
  }
}

function skipTomlInlineTrivia(text, start) {
  const len = text.length
  let i = start
  while (i < len) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n') { i += 1; continue }
    if (ch === '\r') {
      if (text[i + 1] !== '\n') return undefined
      i += 2
      continue
    }
    if (ch === '#') {
      while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1
      continue
    }
    break
  }
  return i
}

const TOML_INLINE_NUMBER = /^(?:[+-]?(?:\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?|inf|nan)|0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+)$/u

function parseTomlInlineScalarAt(text, start) {
  const len = text.length
  let i = start
  if (text[i] === '"' || text[i] === "'") {
    const parsed = parseTomlStringAt(text, i)
    return parsed === undefined ? undefined : { value: parsed.value, end: parsed.end }
  }
  if (text[i] === '[') {
    let depth = 0
    while (i < len) {
      const ch = text[i]
      if (ch === '#') { while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1; continue }
      if (ch === '"' || ch === "'") {
        const parsed = parseTomlStringAt(text, i)
        if (parsed === undefined) return undefined
        i = parsed.end
        continue
      }
      if (ch === '[') { depth += 1; i += 1; continue }
      if (ch === ']') {
        if (depth <= 0) return undefined
        depth -= 1
        i += 1
        if (depth === 0) return { value: undefined, end: i }
        continue
      }
      if (ch === '\r') {
        if (text[i + 1] !== '\n') return undefined
        i += 2
        continue
      }
      i += 1
    }
    return undefined
  }
  for (const word of ['true', 'false']) {
    if (text.startsWith(word, i) && !isTomlBareKeyChar(text[i + word.length])) {
      return { value: word === 'true', end: i + word.length }
    }
  }
  let end = i
  while (end < len) {
    const ch = text[end]
    if (ch === ',' || ch === '}' || ch === '#' || ch === '\n' || ch === '\r') break
    end += 1
  }
  const raw = text.slice(i, end).trimEnd()
  if (raw === '' || !TOML_INLINE_NUMBER.test(raw)) return undefined
  return { value: undefined, end: i + raw.length }
}

function parseTomlInlineTableAt(text, start) {
  const len = text.length
  let i = skipTomlInlineTrivia(text, start + 1)
  if (i === undefined || i >= len) return undefined
  const entries = []
  if (text[i] === '}') return { entries, end: i + 1 }
  while (true) {
    if (i >= len) return undefined
    const key = parseTomlKeyPath(text, i)
    if (key === undefined) return undefined
    i = skipTomlInlineTrivia(text, key.end)
    if (i === undefined || i >= len || text[i] !== '=') return undefined
    i = skipTomlInlineTrivia(text, i + 1)
    if (i === undefined || i >= len) return undefined
    if (text[i] === '{') {
      const nested = parseTomlInlineTableAt(text, i)
      if (nested === undefined) return undefined
      entries.push({ path: [...key.path] })
      for (const entry of nested.entries) entries.push({ path: [...key.path, ...entry.path], value: entry.value })
      i = nested.end
    } else {
      const parsed = parseTomlInlineScalarAt(text, i)
      if (parsed === undefined) return undefined
      entries.push({ path: [...key.path], value: parsed.value })
      i = parsed.end
    }
    i = skipTomlInlineTrivia(text, i)
    if (i === undefined || i >= len) return undefined
    if (text[i] === '}') return { entries, end: i + 1 }
    if (text[i] !== ',') return undefined
    i = skipTomlInlineTrivia(text, i + 1)
    if (i === undefined || i >= len) return undefined
    if (text[i] === '}') return { entries, end: i + 1 }
  }
}

function parseTomlValue(text, start) {
  const len = text.length
  let i = start
  while (i < len && (text[i] === ' ' || text[i] === '\t')) i += 1
  if (i >= len) return undefined
  if (text[i] === '{') {
    const inline = parseTomlInlineTableAt(text, i)
    return inline === undefined ? undefined : { value: undefined, end: inline.end, inlineEntries: inline.entries }
  }
  if (text[i] === '"' || text[i] === "'") {
    const parsed = parseTomlStringAt(text, i)
    return parsed === undefined ? undefined : { value: parsed.value, end: parsed.end }
  }
  for (const word of ['true', 'false']) {
    if (text.startsWith(word, i) && !isTomlBareKeyChar(text[i + word.length])) {
      return { value: word === 'true', end: i + word.length }
    }
  }
  let depth = 0
  let end = i
  while (end < len) {
    const ch = text[end]
    if (ch === '#') { while (end < len && text[end] !== '\n' && text[end] !== '\r') end += 1; continue }
    if (ch === '"' || ch === "'") {
      const parsed = parseTomlStringAt(text, end)
      if (parsed === undefined) return undefined
      end = parsed.end
      continue
    }
    if (ch === '[' || ch === '{') { depth += 1; end += 1; continue }
    if (ch === ']' || ch === '}') {
      if (depth <= 0) return undefined
      depth -= 1
      end += 1
      continue
    }
    if ((ch === '\n' || ch === '\r') && depth === 0) break
    end += 1
  }
  if (depth !== 0) return undefined
  if (end === i && (i >= len || text[i] === '\n' || text[i] === '\r')) return undefined
  return { value: undefined, end }
}

function skipTomlLineTail(text, start) {
  const len = text.length
  let i = start
  while (i < len && (text[i] === ' ' || text[i] === '\t')) i += 1
  if (text[i] === '#') while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1
  if (i >= len) return i
  if (text[i] === '\r') {
    i += 1
    if (text[i] === '\n') i += 1
    return i
  }
  return text[i] === '\n' ? i + 1 : undefined
}

function parseTomlDocument(text) {
  const len = text.length
  const entries = []
  let currentTable = []
  let i = 0
  while (i < len) {
    while (i < len) {
      const ch = text[i]
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i += 1; continue }
      if (ch === '#') { while (i < len && text[i] !== '\n' && text[i] !== '\r') i += 1; continue }
      break
    }
    if (i >= len) break
    if (text[i] === '[') {
      const arrayTable = text[i + 1] === '['
      i += arrayTable ? 2 : 1
      const key = parseTomlKeyPath(text, i)
      if (key === undefined) return undefined
      i = key.end
      while (i < len && (text[i] === ' ' || text[i] === '\t')) i += 1
      if (arrayTable) {
        if (text[i] !== ']' || text[i + 1] !== ']') return undefined
        i += 2
      } else {
        if (text[i] !== ']') return undefined
        i += 1
      }
      const next = skipTomlLineTail(text, i)
      if (next === undefined) return undefined
      i = next
      currentTable = key.path
      entries.push({ table: key.path })
      continue
    }
    const key = parseTomlKeyPath(text, i)
    if (key === undefined) return undefined
    i = key.end
    while (i < len && (text[i] === ' ' || text[i] === '\t')) i += 1
    if (text[i] !== '=') return undefined
    i += 1
    const parsed = parseTomlValue(text, i)
    if (parsed === undefined) return undefined
    const next = skipTomlLineTail(text, parsed.end)
    if (next === undefined) return undefined
    i = next
    const basePath = [...currentTable, ...key.path]
    if (parsed.inlineEntries !== undefined) {
      entries.push({ path: basePath })
      for (const entry of parsed.inlineEntries) {
        entries.push({ path: [...basePath, ...entry.path], value: entry.value })
      }
    } else {
      entries.push({ path: basePath, value: parsed.value })
    }
  }
  return entries
}

export async function codexConfigSkipsOpenAiAuth(home, platform = process.platform, fileEnv = {}, isolated = false) {
  const codexHome = envValue(fileEnv, 'CODEX_HOME', platform)
  let dir
  if (codexHome !== '') {
    if (!isAbsoluteFor(codexHome, platform)) return false
    dir = codexHome
  } else {
    if (isolated === true || typeof home !== 'string' || home === '') return false
    dir = join(home, '.codex')
  }
  const file = join(dir, 'config.toml')
  const flags = fsConstants.O_RDONLY
    | (fsConstants.O_NOFOLLOW ?? 0)
    | (platform === 'win32' ? 0 : (fsConstants.O_NONBLOCK ?? 0))
  let fh
  let text
  try {
    fh = await fspOpen(file, flags)
    const stat = await fh.stat()
    if (!stat.isFile() || stat.size > CODEX_CONFIG_MAX_BYTES) return false
    const buf = Buffer.allocUnsafe(CODEX_CONFIG_MAX_BYTES + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await fh.read(buf, offset, buf.length - offset, null)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > CODEX_CONFIG_MAX_BYTES) return false
    text = buf.subarray(0, offset).toString('utf8')
  } catch (err) {
    debug('codex config read skipped', err)
    return false
  } finally {
    await fh?.close().catch(err => debug('codex config close skipped', err))
  }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1)
  const entries = parseTomlDocument(text)
  if (entries === undefined) return false

  let topProvider
  let selectedProfile
  const profileProviders = new Map()
  const providerRequiresAuth = new Map()
  const providerTables = new Set()
  for (const entry of entries) {
    if (entry.table !== undefined) {
      if (entry.table[0] === 'model_providers' && entry.table.length >= 2) providerTables.add(entry.table[1])
      continue
    }
    const path = entry.path
    if (path[0] === 'model_providers' && path.length >= 2) providerTables.add(path[1])
    if (path.length === 1 && path[0] === 'model_provider' && typeof entry.value === 'string') {
      topProvider = entry.value
    } else if (path.length === 1 && path[0] === 'profile' && typeof entry.value === 'string') {
      selectedProfile = entry.value
    } else if (path.length === 3 && path[0] === 'profiles' && path[2] === 'model_provider' && typeof entry.value === 'string') {
      profileProviders.set(path[1], entry.value)
    } else if (path.length === 3 && path[0] === 'model_providers' && path[2] === 'requires_openai_auth' && typeof entry.value === 'boolean') {
      providerRequiresAuth.set(path[1], entry.value)
    }
  }

  let provider = ''
  if (typeof selectedProfile === 'string' && selectedProfile.trim() !== '') {
    const profileProvider = profileProviders.get(selectedProfile)
    if (typeof profileProvider === 'string' && profileProvider.trim() !== '') provider = profileProvider
  }
  if (provider === '' && typeof topProvider === 'string' && topProvider.trim() !== '') provider = topProvider
  if (provider === '') provider = 'openai'
  const requiresOpenAiAuth = providerRequiresAuth.get(provider)
  if (provider === 'openai') return requiresOpenAiAuth === false
  if (requiresOpenAiAuth === true) return false
  if (CODEX_BUILTIN_PROVIDERS.has(provider)) return true
  return providerTables.has(provider)
}

export async function probeSignIn(executable, check, {
  extraEnv = {},
  isolated = false,
  timeoutMs = 6_000,
  signal,
  platform = process.platform,
  home = homedir(),
  env = process.env,
  runCommand = runProbeCommand,
} = {}) {
  if (!check || typeof check !== 'object') return null

  const isIsolated = isolated === true || Boolean(extraEnv?.CODEX_HOME || extraEnv?.CLAUDE_CONFIG_DIR)
  const fileEnv = isIsolated ? (extraEnv ?? {}) : { ...env, ...(extraEnv ?? {}) }

  const evalFallback = async (fb) => {
    if (!fb) return null
    return probeSignIn(executable, fb, { extraEnv, isolated, timeoutMs, signal, platform, home, env, runCommand })
  }

  if (Array.isArray(check.args) && executable) {
    const res = await runCommand(executable, check.args, {
      env: probeEnv(extraEnv),
      timeoutMs,
      signal,
      platform,
    })
    const combined = `${res.stdout}\n${res.stderr}`.trim()
    let classified = null
    if (check.jsonFlag && combined) {
      try {
        const parsed = JSON.parse(res.stdout.trim() || combined)
        if (typeof parsed?.[check.jsonFlag] === 'boolean') classified = parsed[check.jsonFlag]
      } catch (err) {
        debug('probe auth non-json output', err)
      }
    }
    if (classified === null && check.okPattern) {
      if (check.okPattern.test(combined)) classified = true
      else if (/not logged in|not signed in|logged out|unauthenticated/i.test(combined)) classified = false
    } else if (classified === null && !res.timedOut && res.code !== null) {
      if (res.code === 0) classified = true
      else if (res.code === 1 && !check.fallback) classified = false
    }
    if (classified === false) {
      if (check.codexCustomProvider === true && await codexConfigSkipsOpenAiAuth(home, platform, fileEnv, isIsolated)) {
        return null
      }
      return false
    }
    if (classified !== null) return classified
    if (check.fallback) {
      const fbResult = await evalFallback(check.fallback)
      if (fbResult !== null) return fbResult
    }
    if (!res.timedOut && res.code === 1) {
      if (check.codexCustomProvider === true && await codexConfigSkipsOpenAiAuth(home, platform, fileEnv, isIsolated)) {
        return null
      }
      return false
    }
    return null
  }

  if (check.type === 'macKeychain') {
    const hasEntries = Array.isArray(check.entries) && check.entries.length > 0
    const hasServices = Array.isArray(check.services) && check.services.length > 0
    if (platform !== 'darwin' || isolated || (!hasEntries && !hasServices)) {
      return check.fallback ? evalFallback(check.fallback) : null
    }
    if (hasEntries) {
      for (const entry of check.entries) {
        if (!entry?.service) continue
        const args = ['find-generic-password', '-s', entry.service]
        if (entry.account) args.push('-a', entry.account)
        const res = await runCommand('/usr/bin/security', args, {
          env: cleanEnv(),
          timeoutMs: Math.min(timeoutMs, 2_000),
          signal,
          platform,
        })
        if (res.ok) return true
      }
    }
    if (hasServices) {
      for (const service of check.services) {
        const res = await runCommand('/usr/bin/security', ['find-generic-password', '-s', service], {
          env: cleanEnv(),
          timeoutMs: Math.min(timeoutMs, 2_000),
          signal,
          platform,
        })
        if (res.ok) return true
      }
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
      if (check.jsonNonEmptyObject === true) {
        try {
          const parsed = JSON.parse(readFileSync(targetPath, 'utf8').replace(/^\uFEFF/u, ''))
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed).length > 0) {
            return true
          }
        } catch (err) {
          debug('probe auth json parse skipped', err)
        }
      } else if (Array.isArray(check.jsonKeys) && check.jsonKeys.length > 0) {
        if (readJsonHasAnyKey(targetPath, check.jsonKeys)) return true
      } else {
        return true
      }
    }
    return check.fallback ? evalFallback(check.fallback) : null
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
    return check.fallback ? evalFallback(check.fallback) : null
  }

  return check.fallback ? evalFallback(check.fallback) : null
}

export async function probeVersion(executable, {
  args = ['--version'],
  timeoutMs = 3_000,
  signal,
  platform = process.platform,
  runCommand = runProbeCommand,
} = {}) {
  const res = await runCommand(executable, Array.isArray(args) && args.length > 0 ? args : ['--version'], {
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
  platform = process.platform,
  env = process.env,
  home = homedir(),
  searchDirs,
} = {}) {
  const dirs = Array.isArray(searchDirs) ? searchDirs : refreshSearchDirs({ platform, env, home })
  const found = new Map()
  for (const spec of Object.values(ENGINES)) {
    const candidates = Array.isArray(spec.cmds) ? spec.cmds : [spec.cmd]
    let exe
    for (const cmd of candidates) {
      exe = finder(cmd, { platform, env, home, searchDirs: dirs })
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
    const exe = finder(entry.command, { platform, env, home, searchDirs: dirs })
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
