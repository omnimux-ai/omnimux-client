import { constants } from 'node:fs'
import { access, readdir, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { ownChatSessions, retiredTaskSessionIds } from '../vendor/threads.js'
import { checkDirectoryOverlap, dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import { sanitizeFolderId } from './memory-store.js'
import { BotError } from './state.js'

const foldPath = p => (process.platform === 'linux' ? String(p ?? '') : String(p ?? '').toLowerCase())
const HOST_MODULE_RE = /(?:['"`])(?:node:)?(?:fs(?:\/promises)?|child_process|sqlite|worker_threads|vm|inspector(?:\/promises)?|module|cluster|v8)(?:['"`])|(?:['"`])better-sqlite3(?:['"`])|\b(?:createRequire|getBuiltinModule)\b|\bprocess\s*(?:\?\s*\.\s*|\.\s*)(?:binding|dlopen|getBuiltinModule|mainModule)\b|\bprocess\s*(?:\?\s*\.\s*)?\[\s*['"`](?:binding|dlopen|getBuiltinModule|mainModule)['"`]\s*\]/i
const DRIVE_PATH_RE = /^([a-zA-Z]):[\\/](.*)$/
const MSYS_DRIVE_RE = /^\/([a-zA-Z])\/(.*)$/
const SHELL_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const SHELL_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/
const SHELL_APPEND_RE = /^([A-Za-z_][A-Za-z0-9_]*)\+=(.*)$/
const SHELL_INDEXED_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)\[[^\]]*\]\+?=(.*)$/
const PWSH_VAR_TOKEN_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)$/
const SHELL_ASSIGN_PREFIXES = new Set(['export', 'local', 'readonly', 'declare', 'typeset'])
const SHELL_COMPOUND_PREFIXES = new Set([
  '{', '!', 'if', 'then', 'elif', 'else', 'do', 'coproc',
  'while', 'until', 'select', 'function',
])
const STANDALONE_COMPOUND_HEADERS = new Set(['then', 'do', 'else', '{'])
const STRICT_SHELL_WRAPPER_PREFIXES = new Set([
  'command', 'builtin', 'env', 'nohup', 'exec', 'timeout', 'time', 'nice',
  'stdbuf', 'arch', 'caffeinate',
])
const SHELL_WRAPPER_PREFIXES = new Set([...STRICT_SHELL_WRAPPER_PREFIXES, 'script'])
const SUBPROCESS_WRAPPER_PREFIXES = new Set([
  'env', 'nohup', 'exec', 'timeout', 'nice', 'stdbuf', 'arch', 'caffeinate', 'script',
])
const DANGEROUS_ENV_VARS = new Set([
  'IFS',
  'CDPATH',
  'HOME',
  'OLDPWD',
  'PWD',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
  'GLOBIGNORE',
  'FPATH',
  'ZDOTDIR',
  'PS4',
  'SHELLOPTS',
  'BASHOPTS',
  'MAILPATH',
  'EXECIGNORE',
  'FIGNORE',
  'RIPGREP_CONFIG_PATH',
  'GREP_OPTIONS',
  'NODE_OPTIONS',
  'NODE_PATH',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'PYTHONHOME',
  'PYTHONINSPECT',
  'PYTHONUSERBASE',
  'PERL5DB',
  'PERL5DB_THREADED',
  'PERL5OPT',
  'PERL5LIB',
  'PERLLIB',
  'RUBYOPT',
  'RUBYLIB',
  'RUBYPATH',
  'AWKPATH',
  'AWKLIBPATH',
  'GIT_EXEC_PATH',
  'GIT_EXTERNAL_DIFF',
  'GIT_PAGER',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_TEMPLATE_DIR',
  'PAGER',
  'EDITOR',
  'VISUAL',
  'LUA_INIT',
  'LUA_PATH',
  'LUA_CPATH',
])
const DANGEROUS_ENV_PREFIXES = ['LD_', 'DYLD_', 'BASH_FUNC_', 'LUA_INIT', 'LUA_PATH', 'LUA_CPATH']

function isDangerousEnvVar(name) {
  if (typeof name !== 'string' || !name) return false
  if (DANGEROUS_ENV_VARS.has(name)) return true
  return DANGEROUS_ENV_PREFIXES.some(prefix => name.startsWith(prefix))
}

const STRICT_SHELL_NAMES = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'csh', 'tcsh', 'fish',
  'rbash', 'osh', 'pwsh', 'powershell', 'cmd', 'cmd.exe', 'pwsh.exe', 'powershell.exe',
])
const DYNAMIC_BUILTINS = new Set(['eval', 'source', '.', 'alias', 'read', 'mapfile', 'readarray', 'shopt', 'enable'])
const STRICT_TTY_BUILTINS = new Set(['stty', 'bind', 'fc', 'history'])
const SAFE_CLOSER_KEYWORDS = new Set(['done', 'fi', 'esac', '}'])
const SAFE_NOOP_BUILTINS = new Set(['true', 'false', ':'])
const SAFE_CORE_COMMANDS = new Set([
  'echo', 'printf', 'pwd', 'dirname', 'basename', 'realpath', 'readlink', 'stat',
  'file', 'which', 'type', 'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'nl',
  'sort', 'uniq', 'cut', 'paste', 'comm', 'diff', 'cmp', 'tr', 'rev', 'fold',
  'fmt', 'column', 'grep', 'egrep', 'fgrep', 'rg',
])
const SAFE_PWSH_CORE_COMMANDS = new Set([
  ...SAFE_CORE_COMMANDS,
  'get-content', 'gc', 'get-childitem', 'gci', 'write-output', 'select-string',
  'sls', 'get-location', 'gl', 'resolve-path', 'rvpa', 'test-path',
])
const XARGS_PIPE_SAFE_TARGETS = new Set(['wc', 'echo', 'basename', 'dirname', 'true', 'false'])
const SAFE_XARGS_WC_SOURCES = new Set(['ls'])
const ALLOWED_RUNTIME_RE = /^(?:python(?:\d+(?:\.\d+)*)?|node|deno|bun|perl(?:\d+(?:\.\d+)*)?|ruby(?:\d+(?:\.\d+)*)?|php(?:\d+(?:\.\d+)*)?|lua(?:\d+(?:\.\d+)*)?)(?:\.exe)?$/
const AWK_CMD_RE = /^(?:g?awk|[nm]awk)(?:\.exe)?$/
const MAX_CANDIDATE_BASES = 32
const PROTECTED_BASENAMES = new Set([
  'coordination.sqlite', 'coordination.sqlite-wal', 'coordination.sqlite-shm',
  'chat-index.sqlite', 'chat-index.sqlite-wal', 'chat-index.sqlite-shm',
  'usage.sqlite', 'usage.sqlite-wal', 'usage.sqlite-shm',
  'host.lock', 'journal.jsonl', 'pending.json', 'mcp.json', 'telemetry.json',
])

export function extractAttachedOptionPathTails(raw, {
  skipDeepLeadingSlash = false,
  argShortFlags = null,
  pathArgShortFlags = null,
} = {}) {
  if (typeof raw !== 'string' || raw.length <= 2) return []
  if (!raw.startsWith('-') || raw.startsWith('--')) return []
  let firstArgOptIdx = -1
  if (argShortFlags) {
    for (let j = 1; j < raw.length - 1; j += 1) {
      if (argShortFlags.has(raw[j])) {
        firstArgOptIdx = j
        break
      }
    }
  }
  const effectivePathFlags = pathArgShortFlags ?? argShortFlags
  if (firstArgOptIdx !== -1) {
    const flagCh = raw[firstArgOptIdx]
    if (effectivePathFlags && !effectivePathFlags.has(flagCh)) {
      return []
    }
    const tail = raw.slice(firstArgOptIdx + 1)
    return tail && tail !== '.' ? [tail] : []
  }
  const hasPathSignal = raw.includes('/') || raw.includes('\\') || raw.includes('~') || raw.includes('..')
  if (!hasPathSignal) return []
  let stopIdx = raw.length - 1
  for (let i = 1; i < raw.length; i += 1) {
    if (!/[A-Za-z0-9]/.test(raw[i])) {
      stopIdx = i
      break
    }
  }
  const out = []
  for (let k = 1; k <= stopIdx; k += 1) {
    const tail = raw.slice(k)
    if (!tail || tail === '.') continue
    if (skipDeepLeadingSlash && (tail.startsWith('/') || tail.startsWith('\\')) && /[foTeP]/.test(raw.slice(1, k - 1))) {
      continue
    }
    out.push(tail)
  }
  return out
}

export function assertSafeShellInputText(text, { interactivePty = false } = {}) {
  if (typeof text !== 'string' || text === '') return
  if (interactivePty) {
    if (/[\x00-\x09\x0b-\x1f\x7f\u0080-\u009f]/.test(text)) {
      throw new BotError(
        'forbidden',
        'Control, tab, carriage-return, or escape bytes in terminal_send are blocked near protected scope; use newline (\\n), spaces, or terminal_signal instead.',
      )
    }
    return
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u0080-\u009f]/.test(text) || /\r(?!\n)/.test(text)) {
    throw new BotError(
      'forbidden',
      'Control, carriage-return, or escape bytes in shell commands are blocked near protected scope.',
    )
  }
}

export function findInteractiveHistexpandReason(text) {
  if (typeof text !== 'string' || (!text.includes('!') && !text.includes('^'))) return null
  let quote = null
  let lineStart = true
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      lineStart = ch === '\n'
      continue
    }
    if (quote === "$'") {
      if (ch === '\\' && i + 1 < text.length) {
        i += 1
        continue
      }
      if (ch === "'") quote = null
      lineStart = ch === '\n'
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      i += 1
      lineStart = false
      continue
    }
    if (quote === null && ch === '$' && text[i + 1] === "'") {
      quote = "$'"
      i += 1
      lineStart = false
      continue
    }
    if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch
      lineStart = false
      continue
    }
    if (quote === '"' && ch === '"') {
      quote = null
      lineStart = false
      continue
    }
    if (quote === null && ch === '#' && lineStart) {
      while (i + 1 < text.length && text[i + 1] !== '\n') i += 1
      continue
    }
    if (ch === '\n') {
      lineStart = true
      continue
    }
    if (quote === null && lineStart && (ch === ' ' || ch === '\t')) {
      continue
    }
    if (quote === null && lineStart && ch === '^') {
      const nextNl = text.indexOf('\n', i + 1)
      const restOfLine = nextNl === -1 ? text.slice(i + 1) : text.slice(i + 1, nextNl)
      if (restOfLine.includes('^')) {
        return 'Interactive quick history substitution (^old^new) is blocked near protected scope.'
      }
    }
    lineStart = false
    if (ch === '!') {
      const next = text[i + 1]
      if (
        next === '!' || next === '$' || next === '*' || next === '^'
        || next === ':' || next === '#' || next === '?'
        || (next === '-' && /[0-9]/.test(text[i + 2] ?? ''))
        || (next !== undefined && /[0-9A-Za-z_]/.test(next))
      ) {
        return 'Interactive bash history expansion (!) is blocked near protected scope.'
      }
    }
  }
  return null
}

function quotePreservingEscapes(text) {
  if (!text.includes('"')) return `"${text}"`
  if (!text.includes("'")) return `'${text}'`
  return `"${text.replace(/"/g, '\\"')}"`
}

export function normalizeCodeExpressions(code) {
  if (typeof code !== 'string' || code === '') return ''
  let cur = code
  for (let pass = 0; pass < 8; pass += 1) {
    let next = cur
    next = next.replace(/\$\{\s*(['"`])([^'"`\r\n\\]*(?:\\.[^'"`\r\n\\]*)*)\1\s*\}/g, '$2')
    next = next.replace(
      /\[\s*((?:['"`][^'"`\r\n]*['"`]\s*(?:,\s*['"`][^'"`\r\n]*['"`]\s*)*))\s*\]\s*\.\s*join\s*\(\s*(['"`])([^'"`\r\n]*)\2\s*\)/g,
      (_, itemsText, _sepQuote, sep) => {
        const parts = []
        for (const m of itemsText.matchAll(/(['"`])([^'"`\r\n]*)\1/g)) {
          parts.push(m[2])
        }
        return quotePreservingEscapes(parts.join(sep))
      },
    )
    next = next.replace(
      /(['"`])([^'"`\r\n]*)\1\s*\+\s*(['"`])([^'"`\r\n]*)\3/g,
      (_, _q1, left, _q2, right) => quotePreservingEscapes(`${left}${right}`),
    )
    if (next === cur) break
    cur = next
  }
  return cur
}

export function hasDirectHostModuleAccess(code) {
  if (typeof code !== 'string' || code === '') return false
  if (HOST_MODULE_RE.test(code)) return true
  const normalized = normalizeCodeExpressions(code)
  return normalized !== code && HOST_MODULE_RE.test(normalized)
}

export function parseSequenceBody(body, maxBranches = 64) {
  if (typeof body !== 'string' || body === '') return null
  const charMatch = /^([A-Za-z])\.\.([A-Za-z])(?:\.\.(-?\d+))?$/.exec(body)
  if (charMatch) {
    const c1 = charMatch[1].charCodeAt(0)
    const c2 = charMatch[2].charCodeAt(0)
    const rawStep = charMatch[3] !== undefined ? Number.parseInt(charMatch[3], 10) : 1
    const mag = Number.isFinite(rawStep) && rawStep !== 0 ? Math.abs(rawStep) : 1
    const step = c1 <= c2 ? mag : -mag
    const values = []
    let overflowed = false
    for (let code = c1; step > 0 ? code <= c2 : code >= c2; code += step) {
      if (values.length >= maxBranches) {
        overflowed = true
        break
      }
      values.push(String.fromCharCode(code))
    }
    return { values, overflowed }
  }
  const intMatch = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(body)
  if (intMatch) {
    const n1 = Number.parseInt(intMatch[1], 10)
    const n2 = Number.parseInt(intMatch[2], 10)
    if (!Number.isSafeInteger(n1) || !Number.isSafeInteger(n2)) return null
    const abs1 = intMatch[1].startsWith('-') ? intMatch[1].slice(1) : intMatch[1]
    const abs2 = intMatch[2].startsWith('-') ? intMatch[2].slice(1) : intMatch[2]
    const pad = (abs1.length > 1 && abs1.startsWith('0')) || (abs2.length > 1 && abs2.startsWith('0'))
      ? Math.max(abs1.length, abs2.length)
      : 0
    const rawStep = intMatch[3] !== undefined ? Number.parseInt(intMatch[3], 10) : 1
    const mag = Number.isFinite(rawStep) && rawStep !== 0 ? Math.abs(rawStep) : 1
    const step = n1 <= n2 ? mag : -mag
    const values = []
    let overflowed = false
    for (let n = n1; step > 0 ? n <= n2 : n >= n2; n += step) {
      if (values.length >= maxBranches) {
        overflowed = true
        break
      }
      if (pad > 0) {
        values.push(`${n < 0 ? '-' : ''}${String(Math.abs(n)).padStart(pad, '0')}`)
      } else {
        values.push(String(n))
      }
    }
    return { values, overflowed }
  }
  return null
}

export function expandBraceAlternationsWithMeta(token, {
  maxBranches = 64,
  maxSpans = 64,
  maxDepth = 6,
  unquotedMask,
  requireComma = false,
  allowSequence = false,
  allowFallback = true,
} = {}) {
  if (typeof token !== 'string' || token.trim() === '') {
    return { branches: [], overflowed: false, hasRemaining: false }
  }
  if (!token.includes('{')) {
    return { branches: [token], overflowed: false, hasRemaining: false }
  }

  const isBraceBit = (mask, i) => {
    if (!mask) return true
    const v = mask[i]
    return typeof v === 'number' ? (v & 1) !== 0 : Boolean(v)
  }

  const initialMask = unquotedMask
    ? Array.from(token, (_, i) => (
      unquotedMask instanceof Set
        ? (unquotedMask.has(i) ? 1 : 0)
        : (typeof unquotedMask[i] === 'number' ? unquotedMask[i] : (unquotedMask[i] ? 1 : 0))
    ))
    : null
  if (initialMask && !initialMask.some(v => (v & 1) !== 0)) {
    return { branches: [token], overflowed: false, hasRemaining: false }
  }

  const findInnermostBraceSpans = (str, mask) => {
    const stack = []
    const spans = []
    for (let i = 0; i < str.length; i += 1) {
      if (!isBraceBit(mask, i)) continue
      const ch = str[i]
      if (ch === '{') {
        if (stack.length > 0) stack[stack.length - 1].hasNested = true
        stack.push({ start: i, commas: [], hasNested: false })
      } else if (ch === ',') {
        if (stack.length > 0) stack[stack.length - 1].commas.push(i)
      } else if (ch === '}') {
        if (stack.length > 0) {
          const top = stack.pop()
          if (!top.hasNested) {
            if (!requireComma || top.commas.length > 0) {
              spans.push({ start: top.start, end: i, commas: top.commas, seq: null })
            } else if (allowSequence) {
              const seq = parseSequenceBody(str.slice(top.start + 1, i), maxBranches)
              if (seq) spans.push({ start: top.start, end: i, commas: [], seq })
            }
          }
        }
      }
    }
    return spans
  }

  let current = [{ str: token, mask: initialMask }]
  let overflowed = false
  let totalSpans = 0

  for (let depth = 0; depth < maxDepth; depth += 1) {
    let expandedAny = false
    const next = []
    for (const item of current) {
      const spans = findInnermostBraceSpans(item.str, item.mask)
      if (spans.length === 0) {
        next.push(item)
        continue
      }
      expandedAny = true
      let work = [item]
      // Expand sibling innermost spans right-to-left so earlier span indices stay exact
      for (let sIdx = spans.length - 1; sIdx >= 0; sIdx -= 1) {
        if (totalSpans >= maxSpans) {
          overflowed = true
          break
        }
        totalSpans += 1
        const span = spans[sIdx]
        if (span.seq?.overflowed) overflowed = true
        const nextWork = []
        for (const sub of work) {
          const prefixStr = sub.str.slice(0, span.start)
          const prefixMask = sub.mask ? sub.mask.slice(0, span.start) : null
          const suffixStr = sub.str.slice(span.end + 1)
          const suffixMask = sub.mask ? sub.mask.slice(span.end + 1) : null
          if (span.seq) {
            for (const optStr of span.seq.values) {
              if (next.length + nextWork.length >= maxBranches) {
                overflowed = true
                break
              }
              nextWork.push({
                str: `${prefixStr}${optStr}${suffixStr}`,
                mask: sub.mask ? [...prefixMask, ...new Array(optStr.length).fill(0), ...suffixMask] : null,
              })
            }
          } else {
            const boundaries = [span.start, ...span.commas, span.end]
            for (let idx = 0; idx < boundaries.length - 1; idx += 1) {
              if (next.length + nextWork.length >= maxBranches) {
                overflowed = true
                break
              }
              const optStart = boundaries[idx] + 1
              const optEnd = boundaries[idx + 1]
              const optStr = sub.str.slice(optStart, optEnd)
              const optMask = sub.mask ? sub.mask.slice(optStart, optEnd) : null
              nextWork.push({
                str: `${prefixStr}${optStr}${suffixStr}`,
                mask: sub.mask ? [...prefixMask, ...optMask, ...suffixMask] : null,
              })
            }
          }
          if (overflowed) break
        }
        if (nextWork.length > 0) work = nextWork
        if (overflowed) break
      }
      for (const w of work) {
        if (next.length >= maxBranches) {
          overflowed = true
          break
        }
        next.push(w)
      }
      if (overflowed) break
    }
    if (next.length > 0) current = next
    if (overflowed || !expandedAny) break
  }

  const hasRemaining = current.some(item => findInnermostBraceSpans(item.str, item.mask).length > 0)
  const didOverflow = overflowed || hasRemaining
  if (didOverflow && allowFallback) {
    const pieceList = []
    const pieceSeen = new Set()
    for (const part of token.split(/[{}]/)) {
      for (const piece of part.split(',')) {
        const trimmed = piece.trim()
        if (trimmed && !pieceSeen.has(trimmed)) {
          pieceSeen.add(trimmed)
          pieceList.push(trimmed)
        }
      }
    }
    const curStrs = [...new Set(current.map(c => c.str))]
    const reserve = Math.min(pieceList.length, Math.floor(maxBranches / 2))
    const headBudget = Math.max(1, maxBranches - reserve)
    const fallback = new Set(curStrs.slice(0, headBudget))
    for (const piece of pieceList) {
      if (fallback.size >= maxBranches) break
      fallback.add(piece)
    }
    for (const str of curStrs.slice(headBudget)) {
      if (fallback.size >= maxBranches) break
      fallback.add(str)
    }
    return {
      branches: [...fallback].slice(0, maxBranches),
      overflowed: true,
      hasRemaining,
    }
  }

  return {
    branches: [...new Set(current.map(c => c.str))],
    overflowed: didOverflow,
    hasRemaining,
  }
}

export function expandBraceAlternations(token, options = {}) {
  return expandBraceAlternationsWithMeta(token, options).branches
}

function decodeAnsiCSequence(text, startIdx) {
  let out = ''
  let raw = "$'"
  let i = startIdx
  while (i < text.length) {
    const ch = text[i]
    raw += ch
    if (ch === "'") return { dequoted: out, rawPreserved: raw, nextIndex: i, unterminated: false }
    if (ch === '\\' && i + 1 < text.length) {
      const esc = text[i + 1]
      raw += esc
      i += 1
      if (esc === 'n') out += '\n'
      else if (esc === 'r') out += '\r'
      else if (esc === 't') out += '\t'
      else if (esc === 'a') out += '\x07'
      else if (esc === 'b') out += '\b'
      else if (esc === 'f') out += '\f'
      else if (esc === 'v') out += '\v'
      else if (esc === 'e' || esc === 'E') out += '\x1b'
      else if (esc === 'c' && i + 1 < text.length) {
        const ctrl = text[i + 1]
        raw += ctrl
        i += 1
        out += ctrl === '?' ? '\x7f' : String.fromCharCode(ctrl.toUpperCase().charCodeAt(0) ^ 64)
      } else if (esc >= '0' && esc <= '7') {
        const oct = text.slice(i, i + 3).match(/^[0-7]{1,3}/)?.[0] ?? esc
        out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff)
        if (oct.length > 1) {
          const extra = oct.slice(1)
          raw += extra
          i += extra.length
        }
      } else if (esc === 'x') {
        const hex = text.slice(i + 1, i + 3).match(/^[0-9a-fA-F]{1,2}/)?.[0]
        if (hex) {
          out += String.fromCharCode(Number.parseInt(hex, 16))
          raw += hex
          i += hex.length
        } else {
          out += 'x'
        }
      } else if (esc === 'u' || esc === 'U') {
        const maxLen = esc === 'U' ? 8 : 4
        const hex = text.slice(i + 1, i + 1 + maxLen).match(new RegExp(`^[0-9a-fA-F]{1,${maxLen}}`))?.[0]
        if (hex) {
          const cp = Number.parseInt(hex, 16)
          if (cp >= 0 && cp <= 0x10ffff) {
            out += String.fromCodePoint(cp)
          }
          raw += hex
          i += hex.length
        } else {
          out += esc
        }
      } else {
        out += esc
      }
    } else {
      out += ch
    }
    i += 1
  }
  return { dequoted: out, rawPreserved: raw, nextIndex: text.length - 1, unterminated: true }
}

const SHELL_INTERPRETER_NAMES = new Set(['sh', 'bash', 'zsh', 'dash'])

function findMatchingParamBrace(str, openIdx) {
  let depth = 1
  let quote = null
  for (let i = openIdx + 1; i < str.length; i += 1) {
    const ch = str[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < str.length) {
        i += 1
        continue
      }
      if (ch === '"') quote = null
      continue
    }
    if (ch === '\\' && i + 1 < str.length) {
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function stripOuterQuotes(value) {
  if (typeof value !== 'string' || value.length < 2) return value
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
    return value.slice(1, -1)
  }
  return value
}

function stripShellLineContinuations(text, dialect = 'posix') {
  if (dialect !== 'posix' || typeof text !== 'string' || !text.includes('\\\n') && !text.includes('\\\r\n')) {
    return text
  }
  let out = ''
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      out += ch
      continue
    }
    if (quote === "$'") {
      if (ch === '\\' && i + 1 < text.length) {
        out += ch + text[i + 1]
        i += 1
        continue
      }
      if (ch === "'") quote = null
      out += ch
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      if (text[i + 1] === '\n') {
        i += 1
        continue
      }
      if (text[i + 1] === '\r' && text[i + 2] === '\n') {
        i += 2
        continue
      }
      out += ch + text[i + 1]
      i += 1
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      out += ch
      continue
    }
    if (ch === '$' && text[i + 1] === "'") {
      quote = "$'"
      out += "$'"
      i += 1
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
    }
    out += ch
  }
  return out
}

function checkBareDollarStrict(str, dollarIdx, quote) {
  const next = str[dollarIdx + 1]
  if (next === undefined || next === ' ' || next === '\t' || next === '\n' || next === '\r') {
    return null
  }
  if (quote === '"' && next === '"') return null
  if (/^[A-Za-z_]/.test(next)) {
    const varMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(str.slice(dollarIdx + 1))
    if (varMatch && varMatch[0] === '_') {
      return 'Special shell parameter $_ is blocked near protected scope.'
    }
    return null
  }
  return 'Unresolvable shell special parameter or dynamic expansion near protected scope.'
}

export function expandParamString(str, {
  vars,
  addVar,
  dialect = 'posix',
  updateVars = false,
  strictShell = false,
  depth = 0,
  maxVariants = 64,
} = {}) {
  if (typeof str !== 'string' || !str.includes('$')) {
    return { primary: str, variants: [str], unresolvableReason: null }
  }
  if (depth > 16) {
    return {
      primary: str,
      variants: [str],
      unresolvableReason: strictShell ? 'Overly nested shell parameter expansion near protected scope.' : null,
    }
  }

  let curPrimary = ''
  let curVariants = ['']
  let pos = 0
  let unresolvableReason = null
  let hasMultiValuedSetVar = false

  for (let i = 0; i < str.length; i += 1) {
    if (str[i] !== '$') continue
    let tokenEnd = -1
    let primaryRepl = null
    let replVariants = null
    let replFromSetMulti = false

    if (str[i + 1] === '{') {
      const closeIdx = findMatchingParamBrace(str, i + 1)
      if (closeIdx === -1) {
        if (strictShell && !unresolvableReason) {
          unresolvableReason = 'Unclosed shell parameter expansion near protected scope.'
        }
        continue
      }
      const inner = str.slice(i + 2, closeIdx)
      if (dialect === 'posix') {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-=+?])([\s\S]*))?$/.exec(inner)
        if (!m) {
          i = closeIdx
          continue
        }
        const [, varName, op, expr = ''] = m
        const rawSet = vars.get(varName)
        const curVals = rawSet instanceof Set ? [...rawSet] : (typeof rawSet === 'string' ? [rawSet] : [])
        const isSet = curVals.length > 0
        const curVal = curVals.at(-1) ?? ''
        if (!op) {
          primaryRepl = isSet ? curVal : ''
          replVariants = isSet ? curVals : ['', str.slice(i, closeIdx + 1)]
          replFromSetMulti = isSet && curVals.length > 1
        } else {
          const exprRes = expandParamString(expr, {
            vars,
            addVar,
            dialect,
            updateVars,
            strictShell,
            depth: depth + 1,
            maxVariants: 32,
          })
          if (exprRes.unresolvableReason && !unresolvableReason) {
            unresolvableReason = exprRes.unresolvableReason
          }
          const exprCandidates = new Set()
          for (const v of exprRes.variants) {
            const dequoted = stripOuterQuotes(v)
            if (v.includes('{')) {
              const bRes = expandBraceAlternationsWithMeta(dequoted, {
                maxBranches: 16,
                requireComma: true,
                allowSequence: true,
                allowFallback: !strictShell,
              })
              if (strictShell && bRes.overflowed && !unresolvableReason) {
                unresolvableReason = 'Brace expansion limit exceeded inside parameter expansion near protected scope.'
              }
              for (const b of bRes.branches) {
                exprCandidates.add(b)
              }
            } else {
              exprCandidates.add(dequoted)
            }
            if (dequoted !== v) exprCandidates.add(v)
          }
          const primaryExpr = stripOuterQuotes(exprRes.primary)
          const isNonEmpty = curVals.some(v => v !== '')
          const hasEmptyOrUnset = !isSet || (op.startsWith(':') && curVals.some(v => v === ''))
          const useAlt = op.startsWith(':') ? isNonEmpty : isSet
          if (op === ':+' || op === '+') {
            primaryRepl = useAlt ? primaryExpr : ''
          } else {
            primaryRepl = useAlt ? curVal : primaryExpr
          }
          if (strictShell && (op === ':=' || op === '=') && isDangerousEnvVar(varName) && !unresolvableReason) {
            unresolvableReason = `Dangerous shell environment assignment "${varName}" is blocked near protected scope.`
          }
          if ((op === ':=' || op === '=') && hasEmptyOrUnset && updateVars) {
            if (typeof addVar === 'function') {
              for (const cand of exprCandidates) addVar(varName, cand)
              addVar(varName, primaryExpr)
            } else if (vars.size < 64 || vars.has(varName)) {
              const set = vars.get(varName) instanceof Set ? vars.get(varName) : new Set()
              for (const cand of exprCandidates) {
                if (set.size < 16) set.add(String(cand).slice(0, 4096))
              }
              vars.set(varName, set)
            }
          }
          replVariants = [...new Set([primaryRepl, ...curVals, ...exprCandidates, ...(op === ':+' || op === '+' ? [''] : [])])]
          replFromSetMulti = replVariants.length > 1
        }
        tokenEnd = closeIdx + 1
      } else {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(inner)
        if (!m) {
          i = closeIdx
          continue
        }
        const varName = m[1]
        if (!vars.has(varName)) {
          i = closeIdx
          continue
        }
        const rawSet = vars.get(varName)
        const curVals = rawSet instanceof Set ? [...rawSet] : [rawSet]
        primaryRepl = curVals.at(-1) ?? ''
        replVariants = curVals
        replFromSetMulti = curVals.length > 1
        tokenEnd = closeIdx + 1
      }
    } else {
      const bareMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(str.slice(i + 1))
      if (bareMatch) {
        const varName = bareMatch[0]
        const full = str.slice(i, i + 1 + varName.length)
        if (vars.has(varName)) {
          const rawSet = vars.get(varName)
          const curVals = rawSet instanceof Set ? [...rawSet] : [rawSet]
          primaryRepl = curVals.at(-1) ?? ''
          replVariants = curVals
          replFromSetMulti = curVals.length > 1
        } else if (dialect === 'posix') {
          primaryRepl = full
          replVariants = [full, '']
        } else {
          i += varName.length
          continue
        }
        tokenEnd = i + 1 + varName.length
      }
    }

    if (tokenEnd === -1) continue

    const lit = str.slice(pos, i)
    curPrimary = `${curPrimary}${lit}${primaryRepl}`
    if (replFromSetMulti) hasMultiValuedSetVar = true
    const nextSet = new Set([curPrimary])
    let truncated = false
    for (const prev of curVariants) {
      for (const r of replVariants) {
        if (nextSet.size >= maxVariants) {
          truncated = true
          break
        }
        nextSet.add(`${prev}${lit}${r}`)
      }
      if (truncated) break
    }
    if (truncated && strictShell && hasMultiValuedSetVar && !unresolvableReason) {
      unresolvableReason = 'Shell parameter expansion variant limit exceeded near protected scope.'
    }
    curVariants = [...nextSet]
    pos = tokenEnd
    i = tokenEnd - 1
  }

  if (pos === 0) {
    return { primary: str, variants: [str], unresolvableReason }
  }
  const tail = str.slice(pos)
  if (tail) {
    curPrimary = `${curPrimary}${tail}`
    curVariants = curVariants.map(v => `${v}${tail}`)
  }
  return { primary: curPrimary, variants: curVariants, unresolvableReason }
}

export function extractCommandSubstitutionScripts(text) {
  if (typeof text !== 'string' || (!text.includes('$(') && !text.includes('`'))) return []
  const scripts = []
  let quote = null
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '\\' && i + 1 < text.length) {
      i += 1
      continue
    }
    if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch
      continue
    }
    if (quote === '"' && ch === '"') {
      quote = null
      continue
    }
    if (ch === '`') {
      const start = i + 1
      let end = -1
      for (let j = start; j < text.length; j += 1) {
        if (text[j] === '\\' && j + 1 < text.length) {
          j += 1
          continue
        }
        if (text[j] === '`') {
          end = j
          break
        }
      }
      if (end !== -1) {
        const inner = text.slice(start, end).trim()
        if (inner) scripts.push(inner)
        i = end
      }
      continue
    }
    if (ch === '$' && text[i + 1] === '(') {
      const start = i + 2
      let depth = 1
      let subQuote = null
      let end = -1
      for (let j = start; j < text.length; j += 1) {
        const c = text[j]
        if (subQuote === "'") {
          if (c === "'") subQuote = null
          continue
        }
        if (c === '\\' && j + 1 < text.length) {
          j += 1
          continue
        }
        if (subQuote === '"' && c === '"') {
          subQuote = null
          continue
        }
        if (subQuote === null && (c === "'" || c === '"')) {
          subQuote = c
          continue
        }
        if (subQuote === null) {
          if (c === '(') depth += 1
          else if (c === ')') {
            depth -= 1
            if (depth === 0) {
              end = j
              break
            }
          }
        }
      }
      if (end !== -1) {
        const inner = text.slice(start, end).trim()
        if (inner) scripts.push(inner)
        i = end
      }
    }
  }
  return scripts
}

function parseWrapperOptions(tokens, startIndex, spec, { strictShell = false } = {}) {
  let i = startIndex
  let violation = null
  const setViolation = (msg) => {
    if (!violation) violation = msg
  }

  while (i < tokens.length) {
    const tok = tokens[i]
    const a = tok.dequoted
    if (!a && !(strictShell && tok.hasUnquotedDollar)) break

    if (a === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar) {
      i += 1
      break
    }

    if (
      strictShell
      && tok.hasUnquotedDollar
      && (tok.hasIfsMultiWord || (Array.isArray(tok.ifsWords) && tok.ifsWords.some(w => w.startsWith('-'))))
    ) {
      setViolation(`Dynamic or multi-word argument "${a}" in "${spec.name}" is blocked near protected scope.`)
      break
    }

    if (spec.acceptAssign && SHELL_ASSIGN_RE.test(a)) {
      const cands = [a, ...(tok.braceBranches ?? [])].filter(Boolean)
      for (const cand of cands) {
        const m = SHELL_ASSIGN_RE.exec(cand)
        if (m && isDangerousEnvVar(m[1])) {
          setViolation(`Dangerous environment assignment "${m[1]}" in "${spec.name}" is blocked near protected scope.`)
        }
      }
      i += 1
      continue
    }

    if (!a.startsWith('-')) {
      break
    }
    if (a === '-') {
      setViolation(`Unsupported "-" argument in "${spec.name}" is blocked near protected scope.`)
      break
    }
    if (tok.hasNonSystemDollar || (tok.braceBranches?.length ?? 1) > 1) {
      setViolation(`Dynamic option flag "${a}" in "${spec.name}" is blocked near protected scope.`)
      break
    }

    if (a.startsWith('--')) {
      const eqIdx = a.indexOf('=')
      const optName = eqIdx === -1 ? a : a.slice(0, eqIdx)
      const hasEq = eqIdx !== -1
      const inlineVal = hasEq ? a.slice(eqIdx + 1) : undefined

      if (spec.forbiddenLong?.has(optName)) {
        setViolation(`Option "${optName}" in "${spec.name}" is blocked near protected scope.`)
        break
      }
      if (spec.boolLong?.has(optName)) {
        if (hasEq) {
          setViolation(`Unexpected value for option "${optName}" in "${spec.name}" near protected scope.`)
          break
        }
        spec.onOption?.(optName, undefined, tok, setViolation)
        i += 1
        continue
      }
      if (spec.argLong?.has(optName)) {
        let argVal = inlineVal
        let argTok = tok
        if (!hasEq) {
          if (i + 1 >= tokens.length) {
            setViolation(`Missing argument for "${optName}" in "${spec.name}" near protected scope.`)
            break
          }
          argTok = tokens[i + 1]
          argVal = argTok.dequoted
          i += 2
        } else {
          i += 1
        }
        spec.onOption?.(optName, argVal, argTok, setViolation)
        continue
      }
      if (spec.optArgLong?.has(optName)) {
        spec.onOption?.(optName, hasEq ? inlineVal : undefined, tok, setViolation)
        i += 1
        continue
      }
      setViolation(`Unrecognized option "${a}" in "${spec.name}" is blocked near protected scope.`)
      break
    }

    if (spec.specialSingleDashArg?.has(a)) {
      if (i + 1 >= tokens.length) {
        setViolation(`Missing argument for "${a}" in "${spec.name}" near protected scope.`)
        break
      }
      const argTok = tokens[i + 1]
      spec.onOption?.(a, argTok.dequoted, argTok, setViolation)
      i += 2
      continue
    }

    if (
      spec.specialSingleDash?.has(a)
      || (spec.specialSingleDashRe && spec.specialSingleDashRe.test(a))
    ) {
      spec.onOption?.(a, undefined, tok, setViolation)
      i += 1
      continue
    }

    let consumedNext = false
    for (let pos = 1; pos < a.length; pos += 1) {
      const ch = a[pos]
      const shortOpt = `-${ch}`
      if (spec.forbiddenShort?.has(ch)) {
        setViolation(`Option "${shortOpt}" in "${spec.name}" is blocked near protected scope.`)
        break
      }
      if (spec.optArgShort?.has(ch)) {
        const inlineVal = pos + 1 < a.length ? a.slice(pos + 1) : undefined
        spec.onOption?.(shortOpt, inlineVal, tok, setViolation)
        i += 1
        consumedNext = true
        break
      }
      if (spec.argShort?.has(ch)) {
        if (pos + 1 < a.length) {
          const inlineVal = a.slice(pos + 1)
          spec.onOption?.(shortOpt, inlineVal, tok, setViolation)
          i += 1
        } else {
          if (i + 1 >= tokens.length) {
            setViolation(`Missing argument for "${shortOpt}" in "${spec.name}" near protected scope.`)
            break
          }
          const argTok = tokens[i + 1]
          spec.onOption?.(shortOpt, argTok.dequoted, argTok, setViolation)
          i += 2
        }
        consumedNext = true
        break
      }
      if (spec.boolShort?.has(ch)) {
        spec.onOption?.(shortOpt, undefined, tok, setViolation)
        continue
      }
      setViolation(`Unrecognized option "${shortOpt}" in "${spec.name}" is blocked near protected scope.`)
      break
    }
    if (violation) break
    if (!consumedNext) i += 1
  }

  return { nextIndex: i, violation }
}

const WRAPPER_SPECS = {
  env: {
    name: 'env',
    boolShort: new Set(['i', '0', 'v']),
    argShort: new Set(['u', 'P', 'a']),
    forbiddenShort: new Set(['S', 'C']),
    boolLong: new Set(['--ignore-environment', '--null', '--debug', '--help', '--version']),
    argLong: new Set(['--unset', '--block-signal', '--ignore-signal', '--default-signal', '--argv0']),
    forbiddenLong: new Set(['--split-string', '--chdir']),
    acceptAssign: true,
    onOption: (opt, val, argTok, setViolation) => {
      if ((opt === '-u' || opt === '--unset') && argTok && (argTok.hasNonSystemDollar || (argTok.braceBranches?.length ?? 1) > 1)) {
        setViolation('Dynamic argument in "env" is blocked near protected scope.')
      }
    },
  },
  exec: {
    name: 'exec',
    boolShort: new Set(['c', 'l']),
    argShort: new Set(['a']),
  },
  timeout: {
    name: 'timeout',
    boolShort: new Set(['v', 'p']),
    argShort: new Set(['s', 'k']),
    boolLong: new Set(['--preserve-status', '--foreground', '--verbose', '--help', '--version']),
    argLong: new Set(['--signal', '--kill-after']),
  },
  time: {
    name: 'time',
    boolShort: new Set(['p', 'v', 'a', 'l', 'h']),
    argShort: new Set(['o', 'f']),
    boolLong: new Set(['--portability', '--verbose', '--append', '--quiet', '--help', '--version']),
    argLong: new Set(['--output', '--format']),
  },
  arch: {
    name: 'arch',
    specialSingleDash: new Set([
      '-32', '-64', '-c', '-h', '-i386', '-x86_64', '-x86_64h',
      '-arm64', '-arm64e', '-ppc', '-ppc64',
    ]),
    specialSingleDashArg: new Set(['-arch', '-d', '-e']),
    onOption: (opt, val, argTok, setViolation) => {
      if (opt === '-e') {
        const cands = [val, ...(argTok?.braceBranches ?? [])].filter(Boolean)
        for (const cand of cands) {
          const m = SHELL_ASSIGN_RE.exec(cand)
          const varName = m ? m[1] : cand.split('=')[0]
          if (isDangerousEnvVar(varName)) {
            setViolation(`Dangerous environment assignment "${varName}" in "arch -e" is blocked near protected scope.`)
          }
        }
        if (argTok?.hasNonSystemDollar) {
          setViolation('Dynamic environment assignment in "arch -e" is blocked near protected scope.')
        }
      }
    },
  },
  nice: {
    name: 'nice',
    specialSingleDashRe: /^-\d+$/,
    argShort: new Set(['n']),
    boolLong: new Set(['--help', '--version']),
    argLong: new Set(['--adjustment']),
  },
  stdbuf: {
    name: 'stdbuf',
    argShort: new Set(['i', 'o', 'e']),
    boolLong: new Set(['--help', '--version']),
    argLong: new Set(['--input', '--output', '--error']),
  },
  caffeinate: {
    name: 'caffeinate',
    boolShort: new Set(['d', 'i', 'm', 's', 'u']),
    argShort: new Set(['w', 't']),
  },
  nohup: {
    name: 'nohup',
    boolLong: new Set(['--help', '--version']),
  },
  command: {
    name: 'command',
    boolShort: new Set(['p', 'v', 'V']),
  },
  builtin: {
    name: 'builtin',
  },
  script: {
    name: 'script',
    boolShort: new Set(['a', 'd', 'e', 'f', 'F', 'k', 'p', 'q', 'r', 'u']),
    argShort: new Set(['t', 'T', 'O', 'I', 'B', 'm', 'o']),
    forbiddenShort: new Set(['c']),
    boolLong: new Set(['--append', '--echo', '--flush', '--force', '--return', '--quiet', '--help', '--version']),
    argLong: new Set(['--timing', '--log-out', '--log-in', '--log-io', '--logging-format', '--output-limit']),
    forbiddenLong: new Set(['--command']),
  },
}

const GREP_OPTION_SPEC = {
  name: 'grep',
  boolShort: new Set(['n', 'i', 'v', 'c', 'l', 'q', 'w', 'x', 'E', 'F', 'G', 'H', 'h', 's', 'a', 'b', 'I', 'L', 'o', 'u', 'z', 'Z']),
  argShort: new Set(['e', 'f', 'm', 'A', 'B', 'C']),
  pathArgShort: new Set(['f']),
  forbiddenShort: new Set(['r', 'R', 'd', 'D']),
  boolLong: new Set([
    '--extended-regexp', '--fixed-strings', '--basic-regexp', '--ignore-case',
    '--invert-match', '--word-regexp', '--line-regexp', '--count',
    '--files-with-matches', '--files-without-match', '--line-number',
    '--with-filename', '--no-filename', '--quiet', '--silent', '--no-messages',
    '--only-matching', '--text', '--null', '--line-buffered', '--help', '--version',
  ]),
  argLong: new Set(['--regexp', '--file', '--max-count', '--after-context', '--before-context', '--context', '--binary-files']),
  optArgLong: new Set(['--color', '--colour']),
  forbiddenLong: new Set(['--recursive', '--dereference-recursive', '--directories', '--devices']),
  stopOnPositional: false,
}

const LS_OPTION_SPEC = {
  name: 'ls',
  boolShort: new Set(['a', 'A', 'l', 'h', '1', 'd', 'F', 't', 'r', 'S', 'i', 'n', 'R', 'C', 'm', 'p', 'q', 's', 'u', 'U', 'x', 'c', 'g', 'o', 'B', 'f', 'k']),
  argShort: new Set(),
  pathArgShort: new Set(),
  forbiddenShort: new Set(['L', 'H']),
  boolLong: new Set([
    '--all', '--almost-all', '--classify', '--directory', '--human-readable',
    '--inode', '--numeric-uid-gid', '--recursive', '--reverse', '--size', '--help', '--version',
  ]),
  argLong: new Set(),
  optArgLong: new Set(['--color']),
  forbiddenLong: new Set(['--dereference', '--dereference-command-line', '--dereference-command-line-symlink-to-dir']),
  stopOnPositional: false,
}

const STRICT_CORE_OPTION_SPECS = {
  grep: GREP_OPTION_SPEC,
  egrep: GREP_OPTION_SPEC,
  fgrep: GREP_OPTION_SPEC,
  rg: {
    name: 'rg',
    boolShort: new Set(['n', 'N', 'i', 'v', 'c', 'l', 'q', 'w', 'x', 'F', 'S', 's', 'H', 'I', 'o', 'a', 'b', 'h', 'V']),
    argShort: new Set(['e', 'f', 't', 'T', 'g', 'm', 'A', 'B', 'C', 'd', 'j', 'M', 'E']),
    pathArgShort: new Set(['f']),
    forbiddenShort: new Set(['L', 'z']),
    boolLong: new Set([
      '--line-number', '--no-line-number', '--ignore-case', '--invert-match',
      '--count', '--files-with-matches', '--quiet', '--word-regexp', '--line-regexp',
      '--fixed-strings', '--smart-case', '--case-sensitive', '--with-filename',
      '--no-filename', '--only-matching', '--text', '--byte-offset', '--files',
      '--heading', '--no-heading', '--json', '--vimgrep', '--help', '--version',
    ]),
    argLong: new Set([
      '--regexp', '--file', '--type', '--type-not', '--glob', '--iglob',
      '--max-count', '--after-context', '--before-context', '--context',
      '--max-depth', '--threads', '--max-columns', '--encoding', '--color', '--sort', '--sortr',
    ]),
    forbiddenLong: new Set(['--follow', '--search-zip', '--pre', '--pre-glob']),
    stopOnPositional: false,
  },
  ls: LS_OPTION_SPEC,
  dir: LS_OPTION_SPEC,
  sort: {
    name: 'sort',
    boolShort: new Set(['b', 'c', 'C', 'd', 'f', 'g', 'h', 'i', 'M', 'n', 'r', 'R', 's', 'u', 'V', 'z']),
    argShort: new Set(['k', 't', 'o', 'T', 'S']),
    pathArgShort: new Set(['o', 'T']),
    forbiddenShort: new Set(),
    boolLong: new Set([
      '--ignore-leading-blanks', '--check', '--dictionary-order', '--ignore-case',
      '--general-numeric-sort', '--human-numeric-sort', '--ignore-nonprinting',
      '--month-sort', '--numeric-sort', '--reverse', '--random-sort', '--stable',
      '--unique', '--version-sort', '--zero-terminated', '--help', '--version',
    ]),
    argLong: new Set(['--key', '--field-separator', '--output', '--temporary-directory', '--buffer-size']),
    forbiddenLong: new Set(['--compress-program', '--files0-from']),
    stopOnPositional: false,
  },
  printf: {
    name: 'printf',
    boolShort: new Set(),
    argShort: new Set(),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['v']),
    boolLong: new Set(),
    argLong: new Set(),
    forbiddenLong: new Set(),
    stopOnPositional: true,
  },
  diff: {
    name: 'diff',
    boolShort: new Set(['a', 'B', 'b', 'c', 'd', 'e', 'f', 'i', 'N', 'n', 'p', 'P', 'q', 's', 'T', 't', 'u', 'w', 'y']),
    argShort: new Set(['A', 'C', 'D', 'F', 'I', 'L', 'U']),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['r', 'l']),
    boolLong: new Set([
      '--brief', '--ed', '--expand-tabs', '--forward-ed',
      '--ignore-all-space', '--ignore-blank-lines', '--ignore-case',
      '--ignore-space-change', '--initial-tab', '--minimal', '--new-file',
      '--no-dereference', '--normal', '--rcs',
      '--report-identical-files', '--show-c-function', '--side-by-side',
      '--speed-large-files', '--strip-trailing-cr', '--suppress-common-lines',
      '--text', '--unidirectional-new-file', '--help', '--version',
    ]),
    argLong: new Set([
      '--algorithm', '--ifdef', '--ignore-matching-lines',
      '--label', '--show-function-line', '--tabsize', '--width',
    ]),
    optArgLong: new Set(['--color', '--context', '--unified']),
    forbiddenLong: new Set(['--recursive', '--paginate', '--from-file', '--to-file']),
    stopOnPositional: false,
  },
  file: {
    name: 'file',
    boolShort: new Set(['b', 'E', 'h', 'i', 'I', 'k', 'n', 'N', 'p', 'r', 's', 'v']),
    argShort: new Set(),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['f', 'L', 'm', 'M', 'C', 'S', 'z', 'Z']),
    boolLong: new Set([
      '--brief', '--mime', '--mime-type', '--mime-encoding', '--no-dereference',
      '--keep-going', '--no-buffer', '--no-pad', '--preserve-date',
      '--raw', '--special-files', '--version', '--help',
    ]),
    argLong: new Set(),
    forbiddenLong: new Set([
      '--files-from', '--dereference', '--magic-file', '--compile',
      '--no-sandbox', '--uncompress', '--uncompress-noreport',
    ]),
    stopOnPositional: false,
  },
  wc: {
    name: 'wc',
    boolShort: new Set(['c', 'l', 'm', 'w', 'L']),
    argShort: new Set(),
    pathArgShort: new Set(),
    forbiddenShort: new Set(),
    boolLong: new Set([
      '--bytes', '--chars', '--lines', '--words',
      '--max-line-length', '--help', '--version',
    ]),
    argLong: new Set(['--total']),
    forbiddenLong: new Set(['--files0-from']),
    stopOnPositional: false,
  },
  stat: {
    name: 'stat',
    boolShort: new Set(['F', 'l', 'n', 'q', 'r', 's', 'x']),
    argShort: new Set(['f', 't', 'c']),
    pathArgShort: new Set(),
    forbiddenShort: new Set(['L']),
    boolLong: new Set(['--file-system', '--terse', '--help', '--version']),
    argLong: new Set(['--format', '--printf']),
    forbiddenLong: new Set(['--dereference']),
    stopOnPositional: false,
  },
  readlink: {
    name: 'readlink',
    boolShort: new Set(['f', 'e', 'm', 'n', 'q', 's', 'v', 'z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--canonicalize', '--canonicalize-existing', '--canonicalize-missing',
      '--no-newline', '--quiet', '--silent', '--verbose', '--zero', '--help', '--version',
    ]),
    stopOnPositional: false,
  },
  realpath: {
    name: 'realpath',
    boolShort: new Set(['q', 'e', 'E', 'L', 'm', 'P', 's', 'z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--canonicalize-existing', '--canonicalize-missing', '--logical',
      '--physical', '--quiet', '--no-symlinks', '--zero', '--help', '--version',
    ]),
    argLong: new Set(['--relative-to', '--relative-base']),
    stopOnPositional: false,
  },
  cat: {
    name: 'cat',
    boolShort: new Set(['A', 'b', 'e', 'E', 'l', 'n', 's', 't', 'T', 'u', 'v']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--show-all', '--number-nonblank', '--show-ends', '--number',
      '--squeeze-blank', '--show-tabs', '--show-nonprinting', '--help', '--version',
    ]),
    stopOnPositional: false,
  },
  head: {
    name: 'head',
    specialSingleDashRe: /^-\d+[bckmwKMGTPEZY]?$/,
    boolShort: new Set(['q', 'v', 'z']),
    argShort: new Set(['n', 'c']),
    pathArgShort: new Set(),
    boolLong: new Set(['--quiet', '--silent', '--verbose', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--lines', '--bytes']),
    stopOnPositional: false,
  },
  tail: {
    name: 'tail',
    specialSingleDashRe: /^-\d+[bckmwKMGTPEZY]?$/,
    boolShort: new Set(['f', 'F', 'q', 'r', 'v', 'z']),
    argShort: new Set(['b', 'c', 'n']),
    pathArgShort: new Set(),
    boolLong: new Set(['--follow', '--quiet', '--silent', '--verbose', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--bytes', '--lines']),
    stopOnPositional: false,
  },
  nl: {
    name: 'nl',
    boolShort: new Set(['p']),
    argShort: new Set(['b', 'd', 'f', 'h', 'i', 'l', 'n', 's', 'v', 'w']),
    pathArgShort: new Set(),
    boolLong: new Set(['--no-renumber', '--help', '--version']),
    argLong: new Set([
      '--body-numbering', '--section-delimiter', '--footer-numbering',
      '--header-numbering', '--line-increment', '--join-blank-lines',
      '--number-format', '--number-separator', '--starting-line-number', '--number-width',
    ]),
    stopOnPositional: false,
  },
  uniq: {
    name: 'uniq',
    specialSingleDashRe: /^-\d+$/,
    boolShort: new Set(['c', 'd', 'D', 'i', 'u', 'z']),
    argShort: new Set(['f', 's', 'w']),
    pathArgShort: new Set(),
    boolLong: new Set([
      '--count', '--repeated', '--ignore-case', '--unique',
      '--zero-terminated', '--help', '--version',
    ]),
    optArgLong: new Set(['--all-repeated', '--group']),
    argLong: new Set(['--skip-fields', '--skip-chars', '--check-chars']),
    stopOnPositional: false,
  },
  cut: {
    name: 'cut',
    boolShort: new Set(['n', 's', 'w', 'z']),
    argShort: new Set(['b', 'c', 'd', 'f']),
    pathArgShort: new Set(),
    boolLong: new Set(['--complement', '--only-delimited', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--bytes', '--characters', '--fields', '--delimiter', '--output-delimiter']),
    stopOnPositional: false,
  },
  paste: {
    name: 'paste',
    boolShort: new Set(['s', 'z']),
    argShort: new Set(['d']),
    pathArgShort: new Set(),
    boolLong: new Set(['--serial', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--delimiters']),
    stopOnPositional: false,
  },
  comm: {
    name: 'comm',
    boolShort: new Set(['1', '2', '3', 'i', 'z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--check-order', '--nocheck-order', '--total', '--zero-terminated', '--help', '--version']),
    argLong: new Set(['--output-delimiter']),
    stopOnPositional: false,
  },
  cmp: {
    name: 'cmp',
    boolShort: new Set(['b', 'h', 'l', 's', 'x', 'z']),
    argShort: new Set(['i', 'n']),
    pathArgShort: new Set(),
    boolLong: new Set(['--print-bytes', '--verbose', '--quiet', '--silent', '--help', '--version']),
    argLong: new Set(['--ignore-initial', '--bytes']),
    stopOnPositional: false,
  },
  tr: {
    name: 'tr',
    boolShort: new Set(['c', 'C', 'd', 's', 'u']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--complement', '--delete', '--squeeze-repeats', '--truncate-set1', '--help', '--version']),
    stopOnPositional: true,
  },
  rev: {
    name: 'rev',
    boolShort: new Set(['0', 'h', 'V']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--zero', '--help', '--version']),
    stopOnPositional: false,
  },
  fold: {
    name: 'fold',
    specialSingleDashRe: /^-\d+$/,
    boolShort: new Set(['b', 's']),
    argShort: new Set(['w']),
    pathArgShort: new Set(),
    boolLong: new Set(['--bytes', '--spaces', '--help', '--version']),
    argLong: new Set(['--width']),
    stopOnPositional: false,
  },
  fmt: {
    name: 'fmt',
    specialSingleDashRe: /^-\d+$/,
    boolShort: new Set(['c', 'm', 'n', 'p', 's', 'u']),
    argShort: new Set(['d', 'g', 'l', 't', 'w']),
    pathArgShort: new Set(),
    boolLong: new Set(['--crown-margin', '--split-only', '--tagged-paragraph', '--uniform-spacing', '--help', '--version']),
    argLong: new Set(['--prefix', '--width', '--goal']),
    stopOnPositional: false,
  },
  column: {
    name: 'column',
    boolShort: new Set(['t', 'x', 'n', 'L']),
    argShort: new Set(['c', 's', 'o']),
    pathArgShort: new Set(),
    boolLong: new Set(['--table', '--fillrows', '--keep-empty-lines', '--help', '--version']),
    argLong: new Set(['--columns', '--separator', '--output-separator']),
    stopOnPositional: false,
  },
  which: {
    name: 'which',
    boolShort: new Set(['a', 's']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--all', '--skip-alias', '--help', '--version']),
    stopOnPositional: true,
  },
  type: {
    name: 'type',
    boolShort: new Set(['a', 'f', 'p', 't', 'P']),
    argShort: new Set(),
    pathArgShort: new Set(),
    stopOnPositional: true,
  },
  pwd: {
    name: 'pwd',
    boolShort: new Set(['L', 'P']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--logical', '--physical', '--help', '--version']),
    stopOnPositional: true,
  },
  basename: {
    name: 'basename',
    boolShort: new Set(['a', 'z']),
    argShort: new Set(['s']),
    pathArgShort: new Set(),
    boolLong: new Set(['--multiple', '--zero', '--help', '--version']),
    argLong: new Set(['--suffix']),
    stopOnPositional: false,
  },
  dirname: {
    name: 'dirname',
    boolShort: new Set(['z']),
    argShort: new Set(),
    pathArgShort: new Set(),
    boolLong: new Set(['--zero', '--help', '--version']),
    stopOnPositional: false,
  },
}

const STRICT_PWSH_CMDLET_SPECS = {
  'get-childitem': {
    forbiddenExact: new Set(['r', 's']),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: [
      'path', 'literalpath', 'filter', 'include', 'exclude', 'depth',
      'directory', 'file', 'hidden', 'name', 'attributes', 'force',
      'readonly', 'erroraction', 'ea',
    ],
  },
  'get-content': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: [
      'path', 'literalpath', 'filter', 'include', 'exclude', 'totalcount',
      'head', 'first', 'tail', 'last', 'readcount', 'raw', 'encoding',
      'delimiter', 'wait', 'asbytestream', 'force', 'erroraction', 'ea',
    ],
  },
  'select-string': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: [
      'path', 'literalpath', 'pattern', 'simplematch', 'casesensitive',
      'quiet', 'list', 'notmatch', 'allmatches', 'context', 'encoding',
      'include', 'exclude', 'raw', 'noemphasis', 'culture', 'ordinal',
      'erroraction', 'ea',
    ],
  },
  'resolve-path': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: ['path', 'literalpath', 'relative', 'relativebasepath', 'erroraction', 'ea'],
  },
  'test-path': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: ['path', 'literalpath', 'filter', 'include', 'exclude', 'pathtype', 'isvalid', 'newerthan', 'olderthan', 'erroraction', 'ea'],
  },
  'get-location': {
    forbiddenExact: new Set(),
    forbiddenPrefixes: ['followsymlink', 'recurse'],
    allowedParams: ['stack', 'stackname', 'erroraction', 'ea'],
  },
}
STRICT_PWSH_CMDLET_SPECS.gci = STRICT_PWSH_CMDLET_SPECS['get-childitem']
STRICT_PWSH_CMDLET_SPECS.gc = STRICT_PWSH_CMDLET_SPECS['get-content']
STRICT_PWSH_CMDLET_SPECS.sls = STRICT_PWSH_CMDLET_SPECS['select-string']
STRICT_PWSH_CMDLET_SPECS.rvpa = STRICT_PWSH_CMDLET_SPECS['resolve-path']
STRICT_PWSH_CMDLET_SPECS.gl = STRICT_PWSH_CMDLET_SPECS['get-location']

function checkStrictPwshCmdletOptions(argTokens, spec, displayName) {
  let endOfFlags = false
  for (const tok of argTokens) {
    const val = tok.dequoted
    if (!val && !tok.hasUnquotedDollar) continue
    if (!endOfFlags && (val === '--' || val === '--%') && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar) {
      if (val === '--%') {
        return `PowerShell stop-parsing token "--%" in "${displayName}" is blocked near protected scope.`
      }
      endOfFlags = true
      continue
    }
    if (endOfFlags) continue
    const cands = [...new Set([val, ...(tok.braceBranches ?? [])].filter(Boolean))]
    for (const c of cands) {
      if (!c.startsWith('-') || c === '-') continue
      if (tok.hasNonSystemDollar || tok.hasUnquotedDollar) {
        return `Dynamic flag "${c}" in "${displayName}" is blocked near protected scope.`
      }
      const rawParam = c.replace(/^-+/, '').split(':')[0].toLowerCase()
      if (!rawParam) continue
      if (spec.forbiddenExact?.has(rawParam) || spec.forbiddenPrefixes?.some(fp => fp.startsWith(rawParam) || rawParam.startsWith(fp))) {
        return `Option "${c}" in "${displayName}" is blocked near protected scope.`
      }
      const matches = spec.allowedParams.filter(ap => ap.startsWith(rawParam))
      if (matches.length !== 1) {
        return `Unrecognized or ambiguous option "${c}" in "${displayName}" is blocked near protected scope.`
      }
    }
  }
  return null
}

const AWK_ATTACHED_ARG_SHORT = new Set(['f', 'F', 'v'])
const AWK_PATH_ARG_SHORT = new Set(['f'])
const WRAPPER_PATH_ARG_SHORTS = {
  env: new Set(['P']),
  time: new Set(['o']),
  script: new Set(['t', 'T', 'O', 'I', 'B', 'o']),
}

export function getSegmentAttachedArgShortFlags(seg, dialect = 'posix') {
  const tokens = seg?.tokens
  if (!Array.isArray(tokens) || tokens.length === 0) return null
  const { cmdIndex } = skipCommandPrefixes(tokens, dialect, { strictShell: false })
  if (cmdIndex >= tokens.length) return null
  const baseName = tokens[cmdIndex].dequoted.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (STRICT_CORE_OPTION_SPECS[baseName]) {
    return STRICT_CORE_OPTION_SPECS[baseName].argShort
  }
  if (AWK_CMD_RE.test(baseName)) {
    return AWK_ATTACHED_ARG_SHORT
  }
  return null
}

export function getSegmentAttachedPathArgSpecs(seg, dialect = 'posix') {
  const tokens = seg?.tokens
  if (!Array.isArray(tokens) || tokens.length === 0) return null
  const { cmdIndex } = skipCommandPrefixes(tokens, dialect, { strictShell: false })
  let cmdArgShort = null
  let cmdPathArgShort = null
  if (cmdIndex < tokens.length) {
    const baseName = tokens[cmdIndex].dequoted.split(/[\\/]/).pop()?.toLowerCase() ?? ''
    if (STRICT_CORE_OPTION_SPECS[baseName]) {
      cmdArgShort = STRICT_CORE_OPTION_SPECS[baseName].argShort ?? null
      cmdPathArgShort = STRICT_CORE_OPTION_SPECS[baseName].pathArgShort ?? cmdArgShort
    } else if (AWK_CMD_RE.test(baseName)) {
      cmdArgShort = AWK_ATTACHED_ARG_SHORT
      cmdPathArgShort = AWK_PATH_ARG_SHORT
    }
  }
  const wrapperArgShorts = new Map()
  const wrapperPathArgShorts = new Map()
  let activeWrapper = null
  for (let i = 0; i < Math.min(cmdIndex, tokens.length); i += 1) {
    const baseLow = tokens[i].dequoted.split(/[\\/]/).pop()?.toLowerCase() ?? ''
    if (WRAPPER_SPECS[baseLow]) {
      activeWrapper = baseLow
    } else if (activeWrapper && WRAPPER_SPECS[activeWrapper]?.argShort) {
      wrapperArgShorts.set(i, WRAPPER_SPECS[activeWrapper].argShort)
      wrapperPathArgShorts.set(i, WRAPPER_PATH_ARG_SHORTS[activeWrapper] ?? new Set())
    }
  }
  return { cmdIndex, cmdArgShort, cmdPathArgShort, wrapperArgShorts, wrapperPathArgShorts }
}

function validateStrictCoreOptionToken(optStr, idx, argTokens, spec, displayName, { allowConsumeNext = true } = {}) {
  if (optStr.startsWith('--')) {
    const eqIdx = optStr.indexOf('=')
    const optName = eqIdx === -1 ? optStr : optStr.slice(0, eqIdx)
    const hasEq = eqIdx !== -1
    if (spec.forbiddenLong?.has(optName)) {
      return { violation: `Option "${optName}" in "${displayName}" is blocked near protected scope.` }
    }
    if (spec.boolLong?.has(optName)) {
      if (hasEq) {
        return { violation: `Unexpected value for option "${optName}" in "${displayName}" near protected scope.` }
      }
      return { consumeNext: false }
    }
    if (spec.optArgLong?.has(optName)) {
      return { consumeNext: false }
    }
    if (spec.argLong?.has(optName)) {
      if (!hasEq) {
        if (!allowConsumeNext) {
          return { violation: `Ambiguous multi-branch option "${optName}" in "${displayName}" is blocked near protected scope.` }
        }
        if (idx + 1 >= argTokens.length) {
          return { violation: `Missing argument for "${optName}" in "${displayName}" near protected scope.` }
        }
        return { consumeNext: true }
      }
      return { consumeNext: false }
    }
    return { violation: `Unrecognized option "${optStr}" in "${displayName}" is blocked near protected scope.` }
  }

  if (spec.specialSingleDashRe?.test(optStr)) {
    return { consumeNext: false }
  }

  for (let pos = 1; pos < optStr.length; pos += 1) {
    const ch = optStr[pos]
    const shortOpt = `-${ch}`
    if (spec.forbiddenShort?.has(ch)) {
      return { violation: `Option "${shortOpt}" in "${displayName}" is blocked near protected scope.` }
    }
    if (spec.argShort?.has(ch)) {
      if (pos + 1 < optStr.length) {
        return { consumeNext: false }
      }
      if (!allowConsumeNext) {
        return { violation: `Ambiguous multi-branch option "${shortOpt}" in "${displayName}" is blocked near protected scope.` }
      }
      if (idx + 1 >= argTokens.length) {
        return { violation: `Missing argument for "${shortOpt}" in "${displayName}" near protected scope.` }
      }
      return { consumeNext: true }
    }
    if (spec.boolShort?.has(ch)) {
      continue
    }
    return { violation: `Unrecognized option "${shortOpt}" in "${displayName}" is blocked near protected scope.` }
  }
  return { consumeNext: false }
}

function checkStrictCoreOptions(argTokens, spec, displayName, { dialect = 'posix' } = {}) {
  const tokenBranches = (tok) => {
    if (!tok) return []
    const ifs = dialect === 'posix' && tok.hasUnquotedDollar && Array.isArray(tok.ifsWords)
      ? tok.ifsWords
      : []
    return [...new Set([tok.dequoted, ...(tok.braceBranches ?? []), ...ifs].filter(Boolean))]
  }

  let endOfFlags = false
  for (let i = 0; i < argTokens.length; i += 1) {
    const tok = argTokens[i]
    const val = tok.dequoted
    if (!val && !(dialect === 'posix' && tok.hasUnquotedDollar)) continue
    if (!endOfFlags && val === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar && (tok.braceBranches?.length ?? 1) <= 1) {
      endOfFlags = true
      continue
    }
    if (endOfFlags) continue

    const cands = tokenBranches(tok)
    if (
      dialect === 'posix'
      && tok.hasUnquotedDollar
      && cands.some(c => c.startsWith('-') && c !== '-')
    ) {
      return `Dynamic flag "${val}" in "${displayName}" is blocked near protected scope.`
    }

    const flagCands = cands.filter(c => c.startsWith('-') && c !== '-')
    if (flagCands.length === 0) {
      if (spec.stopOnPositional) {
        endOfFlags = true
      }
      continue
    }

    if (cands.length > 1) {
      if (tok.hasNonSystemDollar) {
        return `Dynamic flag "${val}" in "${displayName}" is blocked near protected scope.`
      }
      if (flagCands.length !== cands.length) {
        return `Ambiguous multi-branch flag "${val}" in "${displayName}" is blocked near protected scope.`
      }
      for (const branch of flagCands) {
        const res = validateStrictCoreOptionToken(branch, i, argTokens, spec, displayName, { allowConsumeNext: false })
        if (res.violation) return res.violation
      }
      continue
    }

    const res = validateStrictCoreOptionToken(flagCands[0], i, argTokens, spec, displayName, { allowConsumeNext: true })
    if (res.violation) return res.violation
    if (res.consumeNext) i += 1
  }
  return null
}

function skipCommandPrefixes(tokens, dialect = 'posix', { strictShell = false } = {}) {
  let i = 0
  let wrapperViolation = null
  let sawWrapper = false
  let usedSubprocessWrapper = false
  let usedCommandWrapper = false
  let usedBuiltinWrapper = false
  let usedTimeKeyword = false
  let usedNegationPrefix = false
  let canUseShellTimeKeyword = true
  let lastWrapperName = null
  let commandQueryFlag = false
  let sawRequiredOperandPrefix = false
  let sawCompoundHeaderOnly = false

  while (i < tokens.length) {
    const tok = tokens[i]
    const val = tok.dequoted
    const low = val.toLowerCase()
    const baseLow = val.split(/[\\/]/).pop()?.toLowerCase() ?? ''

    if (
      dialect === 'posix'
      && !tok.hasQuotesOrEscapes
      && !tok.hasNonSystemDollar
      && (tok.braceBranches?.length ?? 1) <= 1
      && SHELL_COMPOUND_PREFIXES.has(low)
    ) {
      if (strictShell && (low === 'function' || low === 'coproc' || low === 'select')) {
        wrapperViolation = `Shell construct "${low}" is blocked near protected scope.`
        break
      }
      if (low === '!') {
        usedNegationPrefix = true
        canUseShellTimeKeyword = false
      }
      if (low === 'function') {
        i += 1
        if (i < tokens.length && tokens[i].dequoted !== '{') i += 1
        continue
      }
      if (low === 'select') {
        i += 1
        if (i < tokens.length && SHELL_VAR_NAME_RE.test(tokens[i].dequoted)) i += 1
        if (i < tokens.length && tokens[i].dequoted === 'in') {
          i = tokens.length
        }
        continue
      }
      if (STANDALONE_COMPOUND_HEADERS.has(low) && i + 1 === tokens.length) {
        sawCompoundHeaderOnly = true
      } else {
        sawRequiredOperandPrefix = true
      }
      i += 1
      continue
    }

    if (
      (SHELL_ASSIGN_RE.test(tok.rawDequoted ?? val) && SHELL_ASSIGN_RE.test(val))
      || (strictShell && dialect === 'posix' && (
        SHELL_ASSIGN_RE.test(tok.rawDequoted ?? val)
        || SHELL_ASSIGN_RE.test(val)
        || SHELL_APPEND_RE.test(tok.rawDequoted ?? val)
        || SHELL_APPEND_RE.test(val)
        || SHELL_INDEXED_ASSIGN_RE.test(tok.rawDequoted ?? val)
        || SHELL_INDEXED_ASSIGN_RE.test(val)
      ))
    ) {
      if (strictShell && dialect === 'posix') {
        wrapperViolation = `Shell variable assignment "${val}" is blocked near protected scope.`
        break
      }
      canUseShellTimeKeyword = false
      const cands = [val, ...(tok.braceBranches ?? [])].filter(Boolean)
      for (const cand of cands) {
        const am = SHELL_ASSIGN_RE.exec(cand)
        if (am && isDangerousEnvVar(am[1])) {
          wrapperViolation = `Dangerous environment assignment "${am[1]}" is blocked near protected scope.`
        }
      }
      i += 1
      continue
    }

    const allowedWrappers = strictShell ? STRICT_SHELL_WRAPPER_PREFIXES : SHELL_WRAPPER_PREFIXES
    if (dialect === 'posix' && allowedWrappers.has(baseLow)) {
      if (tok.hasNonSystemDollar || (tok.hasUnquotedDollar && tok.hasIfsMultiWord) || (tok.braceBranches?.length ?? 1) > 1) {
        wrapperViolation = `Dynamic wrapper "${val}" is blocked near protected scope.`
        break
      }
      if (usedBuiltinWrapper && (baseLow === 'time' || (SUBPROCESS_WRAPPER_PREFIXES.has(baseLow) && baseLow !== 'exec'))) {
        usedSubprocessWrapper = true
        if (strictShell) {
          wrapperViolation = `"${baseLow}" is not a shell builtin and cannot be invoked via "builtin" near protected scope.`
        }
        break
      }
      sawWrapper = true
      lastWrapperName = baseLow
      const isShellTimeKeyword = baseLow === 'time'
        && canUseShellTimeKeyword
        && !usedCommandWrapper
        && !usedBuiltinWrapper
        && !usedTimeKeyword
        && !usedNegationPrefix
        && !val.includes('/')
        && !val.includes('\\')
        && !tok.hasQuotesOrEscapes
        && tok.rawPreserved === tok.dequoted
      canUseShellTimeKeyword = false
      if (baseLow === 'command') {
        usedCommandWrapper = true
      }
      if (baseLow === 'builtin') {
        usedBuiltinWrapper = true
      }
      if (isShellTimeKeyword) {
        usedTimeKeyword = true
      }
      if (SUBPROCESS_WRAPPER_PREFIXES.has(baseLow) || (baseLow === 'time' && !isShellTimeKeyword)) {
        usedSubprocessWrapper = true
      }
      i += 1

      if (isShellTimeKeyword) {
        if (i < tokens.length && tokens[i].dequoted === '-p' && !tokens[i].hasQuotesOrEscapes) {
          i += 1
        }
        continue
      }

      if (baseLow === 'command') {
        let hasQuery = false
        const res = parseWrapperOptions(tokens, i, {
          ...WRAPPER_SPECS.command,
          onOption: (opt) => {
            if (opt === '-v' || opt === '-V') hasQuery = true
          },
        }, { strictShell })
        if (res.violation) {
          wrapperViolation = res.violation
          break
        }
        commandQueryFlag = hasQuery
        i = res.nextIndex
        continue
      }

      const spec = WRAPPER_SPECS[baseLow]
      if (!spec) continue
      const res = parseWrapperOptions(tokens, i, spec, { strictShell })
      if (res.violation) {
        wrapperViolation = res.violation
        break
      }
      i = res.nextIndex

      if (baseLow === 'timeout') {
        if (i < tokens.length && /^\d+(?:\.\d+)?[smhd]?$/i.test(tokens[i].dequoted)) {
          i += 1
        } else if (strictShell) {
          wrapperViolation = 'Invalid or missing duration for "timeout" near protected scope.'
          break
        }
      }

      if (baseLow === 'script') {
        if (i + 1 < tokens.length) {
          i += 1
          while (i < tokens.length) {
            const afterFile = tokens[i].dequoted
            if (afterFile === '--') {
              i += 1
              break
            }
            if (afterFile === '-c' || afterFile === '--command' || afterFile.startsWith('--command=')) {
              wrapperViolation = 'script -c / --command is blocked near protected scope.'
            }
            if (afterFile.startsWith('-')) {
              i += 1
              continue
            }
            break
          }
        } else if (!wrapperViolation) {
          wrapperViolation = 'Interactive "script" PTY wrapper without safe command is blocked near protected scope.'
        }
      }
      continue
    }
    break
  }

  if (!wrapperViolation && strictShell && i >= tokens.length) {
    if (sawWrapper) {
      const safeEmptyWrapper = lastWrapperName === 'env'
        || (lastWrapperName === 'command' && commandQueryFlag)
      if (!safeEmptyWrapper) {
        wrapperViolation = `Wrapper "${lastWrapperName}" without a command is blocked near protected scope.`
      }
    } else if (sawRequiredOperandPrefix && !sawCompoundHeaderOnly) {
      wrapperViolation = 'Incomplete shell compound prefix is blocked near protected scope.'
    }
  }

  return { cmdIndex: i, wrapperViolation, sawWrapper, usedSubprocessWrapper, commandQueryFlag }
}

export function extractSubshellScriptsFromSegment(seg, dialect = 'posix') {
  const tokens = seg?.tokens
  if (!Array.isArray(tokens) || tokens.length < 3) return []
  const { cmdIndex } = skipCommandPrefixes(tokens, dialect, { strictShell: false })
  if (cmdIndex >= tokens.length) return []
  const cmdCandidates = [tokens[cmdIndex].dequoted, ...(tokens[cmdIndex].braceBranches ?? [])].filter(Boolean)
  const isShellCmd = cmdCandidates.some((cmd) => {
    const baseName = cmd.split(/[\\/]/).pop()?.toLowerCase() ?? ''
    if (dialect === 'pwsh') {
      return baseName === 'pwsh' || baseName === 'powershell' || baseName === 'pwsh.exe' || baseName === 'powershell.exe'
    }
    return SHELL_INTERPRETER_NAMES.has(baseName)
  })
  if (!isShellCmd) return []
  for (let j = cmdIndex + 1; j < tokens.length; j += 1) {
    const arg = tokens[j].dequoted
    if (!arg) continue
    if (dialect === 'pwsh') {
      const low = arg.toLowerCase()
      if (low === '-c' || low === '-command' || low === '-encodedcommand' || low === '-enc') {
        const scriptTok = tokens[j + 1]
        if (!scriptTok) return []
        return [...new Set([scriptTok.dequoted, ...(scriptTok.braceBranches ?? [])].filter(Boolean))]
      }
      if (arg.startsWith('-')) continue
      break
    }
    if (arg === '-o' || arg === '+o') {
      j += 1
      continue
    }
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(arg)) {
      const scriptTok = tokens[j + 1]
      if (!scriptTok) return []
      return [...new Set([scriptTok.dequoted, ...(scriptTok.braceBranches ?? [])].filter(Boolean))]
    }
    if (arg.startsWith('-') || arg.startsWith('+')) continue
    break
  }
  return []
}

function findActiveUnquotedBraceSpans(cells) {
  const stack = []
  const activeSpans = []
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]
    if (!cell.brace) continue
    if (cell.ch === '{') {
      stack.push({ start: i, hasComma: false, hasChildBrace: false })
    } else if (cell.ch === ',') {
      if (stack.length > 0) stack[stack.length - 1].hasComma = true
    } else if (cell.ch === '}') {
      if (stack.length > 0) {
        const top = stack.pop()
        const bodyCells = cells.slice(top.start + 1, i)
        const bodyStr = bodyCells.map(c => c.ch).join('')
        const isSeqLike = !top.hasComma && bodyCells.every(c => !c.q) && (Boolean(parseSequenceBody(bodyStr, 64)) || bodyStr.includes('..'))
        const isActive = top.hasComma || isSeqLike || top.hasChildBrace
        if (isActive) {
          activeSpans.push({ start: top.start, end: i, bodyCells, bodyStr })
          if (stack.length > 0) stack[stack.length - 1].hasChildBrace = true
        }
      }
    }
  }
  return activeSpans
}

function checkStrictExpansionTokenSyntax(tok) {
  if (!tok) return null
  const cells = Array.isArray(tok.cells) ? tok.cells : []
  const dequoted = String(tok.rawDequoted ?? tok.dequoted ?? '')
  const rawPreserved = String(tok.rawPreserved ?? '')

  // 1. Unquoted brace expansion rejection: reject any active unquoted `{...}` containing `~`, `$`, `/`, `\`, or `..`
  if (tok.unquotedBraces?.size > 0 && cells.length > 0) {
    for (const span of findActiveUnquotedBraceSpans(cells)) {
      if (/[~$\\\/]|\.\./.test(span.bodyStr) || span.bodyCells.some(c => c.qt === '\\')) {
        return `Unquoted brace expansion "${rawPreserved || dequoted}" containing restricted syntax is blocked near protected scope.`
      }
    }
  }

  // 2. Tilde & mixed-token rejection: allow ONLY plain literal unquoted `~` / `~/...` or pure single-quoted literal `'...'`
  if (dequoted.includes('~')) {
    const isPureSingleQuoted = cells.length > 0
      && cells.every(c => c.qt === "'")
      && !tok.hasUnquotedDollar
      && !(tok.expandableDollars?.size > 0)
      && !(tok.unquotedBraces?.size > 0)
    if (!isPureSingleQuoted) {
      if (
        tok.hasQuotesOrEscapes
        || tok.hasUnquotedDollar
        || tok.hasNonSystemDollar
        || (tok.expandableDollars?.size > 0)
        || (tok.unquotedBraces?.size > 0)
      ) {
        return `Tilde combined with quotes, escapes, braces, or parameter expansion in "${rawPreserved || dequoted}" is blocked near protected scope.`
      }
      const assignMatch = SHELL_ASSIGN_RE.exec(dequoted)
      if (assignMatch) {
        for (const part of assignMatch[2].split(':')) {
          if (part.startsWith('~') && !/^~(?:$|\/)/.test(part)) {
            return `Tilde expansion "${part}" is blocked near protected scope.`
          }
        }
      } else if (dequoted.startsWith('~') && !/^~(?:$|\/)/.test(dequoted)) {
        return `Tilde expansion "${dequoted}" is blocked near protected scope.`
      }
    }
  }

  return null
}

function checkStrictCommandGate(seg, dialect = 'posix') {
  const tokens = seg?.tokens
  if (!Array.isArray(tokens) || tokens.length === 0) return null
  if (seg.definesFunction) {
    return `Shell function definition "${seg.definesFunction}" is blocked near protected scope.`
  }
  if (dialect === 'posix') {
    for (const tok of [...tokens, ...(seg.redirects ?? [])]) {
      const syntaxErr = checkStrictExpansionTokenSyntax(tok)
      if (syntaxErr) return syntaxErr
    }
  }
  const {
    cmdIndex,
    wrapperViolation,
    sawWrapper,
    commandQueryFlag,
  } = skipCommandPrefixes(tokens, dialect, { strictShell: true })
  if (wrapperViolation) return wrapperViolation
  if (cmdIndex >= tokens.length) return null

  const isStdinPseudoPath = p => !p || p === '-' || p === '/dev/stdin' || p.startsWith('/dev/fd/')
  const tokenAllBranches = (tok) => {
    if (!tok) return []
    const ifs = dialect === 'posix' && tok.hasUnquotedDollar && Array.isArray(tok.ifsWords)
      ? tok.ifsWords
      : []
    return [...new Set([tok.dequoted, ...(tok.braceBranches ?? []), ...ifs].filter(Boolean))]
  }

  const checkAwkArgs = (baseName, argTokens) => {
    if (
      (argTokens.length === 1 && (argTokens[0].dequoted === '--version' || argTokens[0].dequoted === '-Wversion'))
      || (argTokens.length === 2 && argTokens[0].dequoted === '-W' && argTokens[1].dequoted === 'version')
    ) {
      if (argTokens.some(t => t.hasNonSystemDollar || t.hasUnquotedDollar || (t.braceBranches?.length ?? 1) > 1)) {
        return `Dynamic version flag in "${baseName}" is blocked near protected scope.`
      }
      return null
    }
    let hasAwkFileFlag = false
    let endOfFlags = false
    for (let aIdx = 0; aIdx < argTokens.length; aIdx += 1) {
      const tok = argTokens[aIdx]
      const arg = tok.dequoted
      if (!arg && !(dialect === 'posix' && tok.hasUnquotedDollar)) continue
      if (!endOfFlags && arg === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar) {
        endOfFlags = true
        continue
      }
      if (
        !endOfFlags
        && dialect === 'posix'
        && tok.hasUnquotedDollar
        && (tok.hasIfsMultiWord || tokenAllBranches(tok).some(c => c.startsWith('-')))
      ) {
        return `Dynamic option or multi-word argument "${arg}" in "${baseName}" is blocked near protected scope.`
      }
      if (!endOfFlags && arg.startsWith('-')) {
        if (tok.hasNonSystemDollar || tok.hasUnquotedDollar || (tok.braceBranches?.length ?? 1) > 1) {
          return `Dynamic option "${arg}" in "${baseName}" is blocked near protected scope.`
        }
        if (arg === '-f' || arg === '--file' || arg.startsWith('--file=') || (arg.startsWith('-f') && arg.length > 2)) {
          const isSeparateTarget = arg === '-f' || arg === '--file'
          if (isSeparateTarget && aIdx + 1 >= argTokens.length) {
            return `Missing script file for "${baseName} ${arg}" near protected scope.`
          }
          const targetTok = isSeparateTarget ? argTokens[aIdx + 1] : tok
          if (targetTok && (targetTok.hasNonSystemDollar || targetTok.hasUnquotedDollar || (targetTok.braceBranches?.length ?? 1) > 1)) {
            return `Dynamic or multi-branch script target in "${baseName} -f" is blocked near protected scope.`
          }
          const fTarget = isSeparateTarget
            ? targetTok?.dequoted
            : (arg.startsWith('--file=') ? arg.slice(7) : arg.slice(2))
          const targetVals = isSeparateTarget && targetTok
            ? [fTarget, ...(targetTok.braceBranches ?? [])]
            : [fTarget]
          for (const tv of targetVals) {
            const parts = typeof tv === 'string' ? tv.trim().split(/\s+/).filter(Boolean) : []
            if (isStdinPseudoPath(tv) || parts.some(p => isStdinPseudoPath(p))) {
              return `Stdin script invocation of "${baseName}" is blocked near protected scope.`
            }
          }
          hasAwkFileFlag = true
          if (isSeparateTarget) aIdx += 1
          continue
        }
        if (arg === '-F' || arg === '-v') {
          if (aIdx + 1 >= argTokens.length) {
            return `Missing argument for "${baseName} ${arg}" near protected scope.`
          }
          aIdx += 1
          continue
        }
        if ((arg.startsWith('-F') && arg.length > 2) || (arg.startsWith('-v') && arg.length > 2)) {
          continue
        }
        return `Flag "${arg}" in "${baseName}" is blocked near protected scope.`
      }
    }
    if (!hasAwkFileFlag) {
      return `Inline script via "${baseName}" without "-f <file>" is blocked near protected scope.`
    }
    return null
  }

  const checkRuntimeArgs = (baseName, argTokens) => {
    if (seg.precededByPipe || seg.hasStdinRedirect) {
      return `Piped or stdin invocation of "${baseName}" is blocked near protected scope.`
    }
    const normBase = baseName.replace(/\.exe$/, '')
    const isNode = normBase === 'node'
    const isDenoOrBun = normBase === 'deno' || normBase === 'bun'
    const isPhp = normBase.startsWith('php')

    if (argTokens.length === 1) {
      const tok0 = argTokens[0]
      const singleArg = tok0.dequoted
      const isVersionFlag = singleArg === '--version'
        || (!isNode && singleArg === '-V')
        || ((isNode || normBase.startsWith('perl') || normBase.startsWith('ruby') || isPhp || normBase.startsWith('lua')) && singleArg === '-v')
      if (isVersionFlag) {
        if (tok0.hasNonSystemDollar || tok0.hasUnquotedDollar || (tok0.braceBranches?.length ?? 1) > 1) {
          return `Dynamic version flag in "${baseName}" is blocked near protected scope.`
        }
        return null
      }
    }

    let endOfFlags = false
    let allowNoScript = false
    let seenSubcmd = false
    const scriptArgs = []
    for (let aIdx = 0; aIdx < argTokens.length; aIdx += 1) {
      const tok = argTokens[aIdx]
      const arg = tok.dequoted
      if (!arg && !(dialect === 'posix' && tok.hasUnquotedDollar)) continue
      if (!endOfFlags && arg === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar) {
        endOfFlags = true
        continue
      }
      if (!endOfFlags && (arg.startsWith('-') || (dialect === 'posix' && tok.hasUnquotedDollar && tokenAllBranches(tok).some(c => c.startsWith('-'))))) {
        if (tok.hasNonSystemDollar || tok.hasUnquotedDollar || (tok.braceBranches?.length ?? 1) > 1) {
          return `Dynamic flag "${arg}" in "${baseName}" is blocked near protected scope.`
        }
        if (isNode && (arg === '--test' || arg === '--check')) {
          if (arg === '--test') allowNoScript = true
          continue
        }
        if (isPhp && arg === '-f') {
          if (aIdx + 1 >= argTokens.length) {
            return `Missing script file for "${baseName} -f" near protected scope.`
          }
          const fTok = argTokens[aIdx + 1]
          if (fTok.hasNonSystemDollar || fTok.hasUnquotedDollar || (fTok.braceBranches?.length ?? 1) > 1) {
            return `Dynamic or multi-branch script target in "${baseName} -f" is blocked near protected scope.`
          }
          const fVals = [fTok.dequoted, ...(fTok.braceBranches ?? [])]
          for (const fv of fVals) {
            const parts = typeof fv === 'string' ? fv.trim().split(/\s+/).filter(Boolean) : []
            if (isStdinPseudoPath(fv) || parts.some(p => isStdinPseudoPath(p))) {
              return `Stdin script invocation of "${baseName}" is blocked near protected scope.`
            }
          }
          scriptArgs.push(fTok.dequoted)
          aIdx += 1
          continue
        }
        return `Flag "${arg}" in "${baseName}" is blocked near protected scope.`
      }
      if (isDenoOrBun && !endOfFlags && !seenSubcmd && scriptArgs.length === 0) {
        if (arg === 'run' || arg === 'test') {
          seenSubcmd = true
          if (arg === 'test') allowNoScript = true
          continue
        }
        return `Subcommand "${arg}" in "${baseName}" is blocked near protected scope.`
      }
      if (tok.hasNonSystemDollar || tok.hasUnquotedDollar || (tok.braceBranches?.length ?? 1) > 1) {
        return `Dynamic or multi-branch script target in "${baseName}" is blocked near protected scope.`
      }
      const posVals = [arg, ...(tok.braceBranches ?? [])]
      for (const pv of posVals) {
        const parts = typeof pv === 'string' ? pv.trim().split(/\s+/).filter(Boolean) : []
        if (isStdinPseudoPath(pv) || parts.some(p => isStdinPseudoPath(p))) {
          return `Stdin script invocation of "${baseName}" is blocked near protected scope.`
        }
      }
      scriptArgs.push(arg)
    }
    if (scriptArgs.length === 0 && !allowNoScript) {
      return `Interactive or stdin invocation of "${baseName}" without script file is blocked near protected scope.`
    }
    return null
  }

  const checkCommandAt = (cmdTok, argTokens, { isNested = false } = {}) => {
    if (!cmdTok) return null
    if (cmdTok.hasNonSystemDollar) {
      return 'Dynamic variable in command position is blocked near protected scope.'
    }
    if (dialect === 'posix' && cmdTok.hasUnquotedDollar && (cmdTok.hasIfsMultiWord || (cmdTok.ifsWords?.length ?? 1) === 0)) {
      return 'Dynamic or multi-word command is blocked near protected scope.'
    }
    const candidates = tokenAllBranches(cmdTok)
    if (candidates.length === 0) {
      return 'Empty command is blocked near protected scope.'
    }
    for (const cand of candidates) {
      const baseName = cand.split(/[\\/]/).pop()?.toLowerCase() ?? ''
      if (STRICT_SHELL_NAMES.has(baseName)) {
        return `Nested shell interpreter "${baseName}" is blocked near protected scope.`
      }
      if (DYNAMIC_BUILTINS.has(baseName)) {
        return `Dynamic shell builtin "${baseName}" is blocked near protected scope.`
      }
      if (STRICT_TTY_BUILTINS.has(baseName)) {
        return `TTY or history mutator "${baseName}" is blocked near protected scope.`
      }
      if (dialect === 'pwsh' && (baseName === 'iex' || baseName === 'invoke-expression' || baseName === '&' || baseName === '.')) {
        return `PowerShell dynamic invocation "${baseName}" is blocked near protected scope.`
      }

      if (commandQueryFlag && !isNested) {
        continue
      }

      // Class A: loop/compound closers, no-ops, and `for <VAR> in ...`
      if (SAFE_CLOSER_KEYWORDS.has(baseName)) {
        if (isNested || argTokens.length > 0) {
          return `Unexpected arguments after "${baseName}" near protected scope.`
        }
        continue
      }
      if (SAFE_NOOP_BUILTINS.has(baseName)) {
        continue
      }
      if (baseName === 'for' && dialect === 'posix' && !isNested) {
        if (
          argTokens.length >= 2
          && !argTokens[0].hasUnquotedDollar
          && !argTokens[1].hasUnquotedDollar
          && SHELL_VAR_NAME_RE.test(argTokens[0].dequoted)
          && !isDangerousEnvVar(argTokens[0].dequoted)
          && argTokens[1].dequoted === 'in'
        ) {
          continue
        }
        return 'Malformed "for" loop construct is blocked near protected scope.'
      }

      // Variable declaration & scope builtins (`export`, `local`, `readonly`, `declare`, `typeset`, `unset`)
      if (SHELL_ASSIGN_PREFIXES.has(baseName) || baseName === 'unset') {
        if (dialect === 'posix') {
          return `Shell variable builtin "${baseName}" is blocked near protected scope.`
        }
        if (baseName === 'local') {
          return 'Shell "local" declaration outside function scope is blocked near protected scope.'
        }
        for (const arg of argTokens) {
          const val = arg.dequoted
          if (!val && !arg.hasUnquotedDollar) continue
          if (val === '--' && !arg.hasNonSystemDollar && !arg.hasUnquotedDollar) continue
          if (
            dialect === 'posix'
            && arg.hasUnquotedDollar
            && (arg.hasIfsMultiWord || tokenAllBranches(arg).some(c => c.startsWith('-') || c.startsWith('+')))
          ) {
            return `Dynamic or multi-word variable assignment in "${baseName}" is blocked near protected scope.`
          }
          if ((val.startsWith('-') || val.startsWith('+')) && /[naAifF]/.test(val.slice(1))) {
            return `Dynamic or typed variable declaration "${baseName} ${val}" is blocked near protected scope.`
          }
          const eqIdx = val.indexOf('=')
          const lhs = eqIdx !== -1 ? val.slice(0, eqIdx) : val
          if (!SHELL_VAR_NAME_RE.test(lhs) || arg.hasNonSystemDollar || (eqIdx !== -1 && arg.rawPreserved?.slice(0, eqIdx).includes('$'))) {
            return `Dynamic variable assignment in "${baseName}" is blocked near protected scope.`
          }
          if (isDangerousEnvVar(lhs)) {
            return `Dangerous environment assignment "${lhs}" in "${baseName}" is blocked near protected scope.`
          }
        }
        continue
      }

      // Class B: directory navigation (`cd`, `chdir`, `pushd`, `popd`, pwsh `set-location`/`sl`)
      if (isCdCommandName(baseName, dialect)) {
        let sawOperand = false
        let endOfFlags = false
        for (const argTok of argTokens) {
          const val = argTok.dequoted
          const argBranches = [...new Set([val, ...(argTok.braceBranches ?? []), ...(dialect === 'posix' && argTok.hasUnquotedDollar ? (argTok.ifsWords ?? []) : [])])]
          if (dialect === 'posix' && argTok.hasUnquotedDollar && argTok.hasIfsMultiWord) {
            return `Empty or multi-word unquoted expansion in "${baseName}" is blocked near protected scope.`
          }
          if (argBranches.some(b => typeof b === 'string' && /^\s*$/.test(b))) {
            return `Empty or whitespace-only operand in "${baseName}" is blocked near protected scope.`
          }
          if (
            dialect === 'posix'
            && argTok.hasUnquotedDollar
            && argTok.expandableDollars?.size > 0
            && argBranches.some(b => typeof b === 'string' && /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[^}]*\})/.test(b))
          ) {
            return `Unresolved shell parameter in "${baseName}" is blocked near protected scope.`
          }
          if (!endOfFlags && (argTok.hasNonSystemDollar || argBranches.length > 1) && argBranches.some(b => typeof b === 'string' && b.startsWith('-'))) {
            return `Dynamic flag "${val}" in "${baseName}" is blocked near protected scope.`
          }
          if (!endOfFlags && val === '--') {
            endOfFlags = true
            continue
          }
          if (val === '-') {
            if (
              baseName === 'pushd'
              || baseName === 'popd'
              || baseName === 'push-location'
              || baseName === 'pop-location'
              || sawOperand
            ) {
              return `Directory-stack dash operand "${val}" in "${baseName}" is blocked near protected scope.`
            }
            sawOperand = true
            continue
          }
          if (!endOfFlags && val.startsWith('-')) {
            if (argTok.hasNonSystemDollar || (argTok.braceBranches?.length ?? 1) > 1) {
              return `Dynamic flag "${val}" in "${baseName}" is blocked near protected scope.`
            }
            if (baseName === 'pushd' || baseName === 'popd' || baseName === 'push-location' || baseName === 'pop-location') {
              return `Flag "${val}" in "${baseName}" is blocked near protected scope.`
            }
            if (!/^-[LP]+$/.test(val)) {
              return `Unsupported flag "${val}" in "${baseName}" is blocked near protected scope.`
            }
            continue
          }
          if ((baseName === 'pushd' || baseName === 'popd' || baseName === 'push-location' || baseName === 'pop-location') && !endOfFlags && /^\+\d+$/.test(val)) {
            return `Stack offset "${val}" in "${baseName}" is blocked near protected scope.`
          }
          if (baseName === 'popd' || baseName === 'pop-location' || sawOperand) {
            return `Extra operand "${val}" in "${baseName}" is blocked near protected scope.`
          }
          sawOperand = true
        }
        if ((baseName === 'pushd' || baseName === 'push-location') && !sawOperand) {
          return `Directory-stack swap "${baseName}" without operand is blocked near protected scope.`
        }
        continue
      }

      // Class C: closed core utilities with declarative OptionSpec / per-tool flag guards
      const coreSet = dialect === 'pwsh' ? SAFE_PWSH_CORE_COMMANDS : SAFE_CORE_COMMANDS
      if (coreSet.has(baseName)) {
        if (dialect === 'pwsh' && STRICT_PWSH_CMDLET_SPECS[baseName]) {
          const pwshErr = checkStrictPwshCmdletOptions(argTokens, STRICT_PWSH_CMDLET_SPECS[baseName], baseName)
          if (pwshErr) return pwshErr
          continue
        }
        const optionSpec = STRICT_CORE_OPTION_SPECS[baseName]
        if (optionSpec) {
          const specErr = checkStrictCoreOptions(argTokens, optionSpec, baseName, { dialect })
          if (specErr) return specErr
          continue
        }
        let endOfFlags = false
        for (let aIdx = 0; aIdx < argTokens.length; aIdx += 1) {
          const arg = argTokens[aIdx]
          const val = arg.dequoted
          if (!val && !(dialect === 'posix' && arg.hasUnquotedDollar)) continue
          if (!endOfFlags && val === '--' && !arg.hasNonSystemDollar && !arg.hasUnquotedDollar) {
            endOfFlags = true
            continue
          }
          if (endOfFlags) continue
          const argCands = tokenAllBranches(arg)
          if (
            dialect === 'posix'
            && arg.hasUnquotedDollar
            && baseName !== 'echo'
            && argCands.some(a => a.startsWith('-') && a !== '-')
          ) {
            return `Dynamic flag "${val}" in "${baseName}" is blocked near protected scope.`
          }
        }
        continue
      }

      // Class D: awk / gawk / nawk / mawk
      if (AWK_CMD_RE.test(baseName)) {
        const awkErr = checkAwkArgs(baseName, argTokens)
        if (awkErr) return awkErr
        continue
      }

      // Class E: strict script runtimes
      if (ALLOWED_RUNTIME_RE.test(baseName)) {
        const rtErr = checkRuntimeArgs(baseName, argTokens, { isNested })
        if (rtErr) return rtErr
        continue
      }

      // Class F: find (no -L/-H/-follow or bundled BSD clusters containing L/H, no -exec/-execdir/-ok/-okdir/-fprint/-fprintf/-fls/-delete)
      if (baseName === 'find') {
        let inPrePathOptions = true
        let skipNextOptionArg = false
        for (let k = 0; k < argTokens.length; k += 1) {
          const argTok = argTokens[k]
          const a = argTok.dequoted
          const cands = tokenAllBranches(argTok)
          if (
            dialect === 'posix'
            && argTok.hasUnquotedDollar
            && (
              argTok.hasIfsMultiWord
              || cands.some(c => c.startsWith('-') || c === ';' || c === '(' || c === ')' || c === '!' || c === '+')
            )
          ) {
            return `Dynamic option, action, or multi-word expansion "${a}" in "find" is blocked near protected scope.`
          }
          if (
            (argTok.braceBranches?.length ?? 1) > 1
            && cands.some(c => c.startsWith('-') || c === ';' || c === '(' || c === ')' || c === '!' || c === '+')
          ) {
            return `Multi-branch option or action "${a}" in "find" is blocked near protected scope.`
          }
          if (cands.some(c => (
            c === '-L' || c === '-H' || c === '-follow'
            || /^-[EHLPXdsxf]*[LH][EHLPXdsxf]*$/.test(c)
            || /^-[EHLPXdsx]*[LH](?:$|[EHLPXdsx]|f)/.test(c)
            || (inPrePathOptions && !/^-[EHLPXdsx]*f/.test(c) && !/^-D/.test(c) && /^-[^-\s]*[LH]/.test(c))
          ))) {
            return `Symlink-following flag "${a}" in "find" is blocked near protected scope.`
          }
          if (cands.some(c => (
            c === '-exec' || c === '-execdir' || c === '-ok' || c === '-okdir'
            || c === '-fprint' || c === '-fprintf' || c === '-fls' || c === '-delete'
          ))) {
            return `Action flag "${a}" in "find" is blocked near protected scope.`
          }
          if (skipNextOptionArg) {
            skipNextOptionArg = false
          } else if (inPrePathOptions) {
            if (a === '-D' || /^-[EHLPXdsx]*f$/.test(a)) {
              skipNextOptionArg = true
            } else if (
              /^-[EHLPXdsx]+$/.test(a)
              || /^-[EHLPXdsx]*f.+$/.test(a)
              || /^-O\d*$/.test(a)
            ) {
              // Valid BSD/GNU pre-path option; keep inPrePathOptions = true
            } else {
              inPrePathOptions = false
            }
          }
        }
        continue
      }

      // Class G: xargs with declarative option parser & piped source/target allowlist
      if (baseName === 'xargs') {
        const replstrs = new Set()
        let hasArgFile = false
        const xargsRes = parseWrapperOptions(argTokens, 0, {
          name: 'xargs',
          boolShort: new Set(['0', 'e', 'o', 'p', 'r', 't', 'x']),
          argShort: new Set(['I', 'J', 'a', 'd', 'E', 'L', 'n', 'P', 'R', 'S', 's']),
          optArgShort: new Set(['i']),
          boolLong: new Set([
            '--null', '--exit', '--open-tty', '--no-run-if-empty',
            '--interactive', '--verbose', '--show-limits', '--help', '--version',
          ]),
          argLong: new Set([
            '--arg-file', '--delimiter', '--eof', '--max-lines',
            '--max-args', '--max-procs', '--max-chars', '--process-slot-var',
          ]),
          optArgLong: new Set(['--replace']),
          onOption: (opt, val, argTok, setViolation) => {
            if (argTok?.hasNonSystemDollar || (argTok?.braceBranches?.length ?? 1) > 1) {
              setViolation('Dynamic option argument in "xargs" is blocked near protected scope.')
              return
            }
            if (opt === '-I' || opt === '-J') {
              if (val) replstrs.add(val)
            } else if (opt === '-i' || opt === '--replace') {
              replstrs.add(val || '{}')
            } else if (opt === '-a' || opt === '--arg-file') {
              hasArgFile = true
            }
          },
        }, { strictShell: true })
        if (xargsRes.violation) return xargsRes.violation
        if (hasArgFile || seg.hasStdinRedirect || !seg.precededByPipe) {
          return 'xargs without safe pipe input or with file/stdin redirection is blocked near protected scope.'
        }
        const k = xargsRes.nextIndex
        if (k >= argTokens.length) {
          continue
        }
        const targetTok = argTokens[k]
        if (targetTok.hasNonSystemDollar || (dialect === 'posix' && targetTok.hasUnquotedDollar && (targetTok.hasIfsMultiWord || (targetTok.ifsWords?.length ?? 1) === 0))) {
          return 'Dynamic variable in xargs target command is blocked near protected scope.'
        }
        const targetCands = tokenAllBranches(targetTok)
        if (targetCands.some(c => (
          c === '%' || c === '{}' || replstrs.has(c)
          || c.includes('{}')
          || [...replstrs].some(r => r && c.includes(r))
        ))) {
          return 'Dynamic xargs command placeholder is blocked near protected scope.'
        }
        if (seg.precededByPipe) {
          for (const argTok of argTokens.slice(k)) {
            const argCands = tokenAllBranches(argTok)
            if (argCands.some(c => c.includes('{}') || [...replstrs].some(r => r && c.includes(r)))) {
              return 'Dynamic xargs placeholder substitution is blocked near protected scope.'
            }
          }
          for (const tc of targetCands) {
            const tBase = tc.split(/[\\/]/).pop()?.toLowerCase() ?? ''
            if (!XARGS_PIPE_SAFE_TARGETS.has(tBase)) {
              return `Piped xargs target "${tBase}" is blocked near protected scope.`
            }
            if (tBase === 'wc') {
              const upSegs = seg.upstreamPipeSegments ?? []
              if (upSegs.length === 0) {
                return 'Piped xargs wc without safe directory-listing source is blocked near protected scope.'
              }
              for (const upSeg of upSegs) {
                const upSkip = skipCommandPrefixes(upSeg.tokens ?? [], dialect, { strictShell: true })
                if (upSkip.wrapperViolation || upSkip.cmdIndex >= (upSeg.tokens?.length ?? 0)) {
                  return 'Unsafe pipe source for xargs wc is blocked near protected scope.'
                }
                const upTok = upSeg.tokens[upSkip.cmdIndex]
                const upCands = tokenAllBranches(upTok)
                const allSafeSource = upCands.length > 0 && upCands.every((uc) => {
                  const uBase = uc.split(/[\\/]/).pop()?.toLowerCase() ?? ''
                  return SAFE_XARGS_WC_SOURCES.has(uBase)
                })
                if (!allSafeSource) {
                  return 'Piped xargs wc is only allowed from safe directory-listing commands near protected scope.'
                }
              }
            }
          }
        }
        const subErr = checkCommandAt(targetTok, argTokens.slice(k + 1), { isNested: true })
        if (subErr) return subErr
        continue
      }

      // Class H: nested allowed wrappers (e.g. xargs env ...)
      if (dialect === 'posix' && STRICT_SHELL_WRAPPER_PREFIXES.has(baseName)) {
        const sub = skipCommandPrefixes([cmdTok, ...argTokens], dialect, { strictShell: true })
        if (sub.wrapperViolation) return sub.wrapperViolation
        if (sub.cmdIndex > 0 && sub.cmdIndex - 1 < argTokens.length) {
          const subErr = checkCommandAt(argTokens[sub.cmdIndex - 1], argTokens.slice(sub.cmdIndex), { isNested: true })
          if (subErr) return subErr
          continue
        }
        return `Unresolvable nested wrapper "${baseName}" is blocked near protected scope.`
      }

      // Closed allowlist default-deny
      return `Command "${baseName}" is not in the strict privacy allowlist near protected scope.`
    }
    return null
  }

  return checkCommandAt(tokens[cmdIndex], tokens.slice(cmdIndex + 1), { isNested: sawWrapper })
}

function extractDiffOperandTokens(argTokens) {
  const spec = STRICT_CORE_OPTION_SPECS.diff
  const operandTokens = []
  const extraArgStrings = []
  let hasNoDereference = false
  let hasRecursive = false
  let endOfFlags = false
  for (let i = 0; i < argTokens.length; i += 1) {
    const tok = argTokens[i]
    const val = tok.dequoted
    if (!val && !(tok.braceBranches?.length > 0) && !tok.hasUnquotedDollar) continue
    if (!endOfFlags && val === '--' && !tok.hasNonSystemDollar && !tok.hasUnquotedDollar && (tok.braceBranches?.length ?? 1) <= 1) {
      endOfFlags = true
      continue
    }
    if (!endOfFlags && val.startsWith('--')) {
      const eqIdx = val.indexOf('=')
      const optName = eqIdx === -1 ? val : val.slice(0, eqIdx)
      if (optName === '--no-dereference') hasNoDereference = true
      if (optName === '--recursive') hasRecursive = true
      if (optName === '--from-file' || optName === '--to-file') {
        if (eqIdx !== -1) {
          extraArgStrings.push(val.slice(eqIdx + 1))
        } else if (i + 1 < argTokens.length) {
          operandTokens.push(argTokens[i + 1])
          i += 1
        }
      } else if (eqIdx === -1 && spec.argLong?.has(optName) && i + 1 < argTokens.length) {
        i += 1
      }
      continue
    }
    if (!endOfFlags && val.startsWith('-') && val !== '-') {
      let consumedNext = false
      for (let pos = 1; pos < val.length; pos += 1) {
        const ch = val[pos]
        if (ch === 'r') hasRecursive = true
        if (spec.argShort?.has(ch)) {
          if (pos + 1 === val.length && i + 1 < argTokens.length) {
            consumedNext = true
          }
          break
        }
      }
      if (consumedNext) i += 1
      continue
    }
    operandTokens.push(tok)
  }
  return { operandTokens, extraArgStrings, hasNoDereference, hasRecursive }
}

export function expandShellTilde(raw, {
  allowTilde = true,
  home = homedir(),
  curDirs = [],
  prevDirs = [],
  dirStack = [],
} = {}) {
  if (typeof raw !== 'string' || raw === '' || !allowTilde || !raw.startsWith('~')) {
    return [raw]
  }
  if (raw === '~') return [home]
  if (/^~[\\/]/.test(raw)) return [join(home, raw.slice(2))]

  const m = /^~([+-])(?:(\d+))?(?:[\\/](.*))?$/.exec(raw)
  if (!m) return [raw]
  const [, sign, idxStr, rest = ''] = m
  let bases = []
  if (idxStr === undefined) {
    bases = sign === '+' ? curDirs : prevDirs
  } else {
    const idx = Number.parseInt(idxStr, 10)
    const stackTopDown = [curDirs, ...dirStack.slice().reverse()]
    if (sign === '+') {
      bases = stackTopDown[idx] ?? []
    } else {
      const fromBottom = stackTopDown.length - 1 - idx
      bases = fromBottom >= 0 ? (stackTopDown[fromBottom] ?? []) : []
    }
  }
  const cleanBases = bases.filter(b => typeof b === 'string' && b !== '')
  if (cleanBases.length === 0) return [raw]
  return [...new Set(cleanBases.map(b => (rest ? join(b, rest) : b)))]
}

function hasUnquotedTildeInCells(cells, dialect = 'posix') {
  if (!Array.isArray(cells) || cells.length === 0) return false
  if (cells[0].ch !== '~' || cells[0].q) return false
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i]
    if (!c.q && ((dialect === 'posix' && c.ch === '/') || (dialect === 'pwsh' && (c.ch === '/' || c.ch === '\\')))) {
      return true
    }
    if (c.q) return false
  }
  return true
}

function extractUnquotedAssignTildeParts(cells, dialect = 'posix') {
  if (dialect !== 'posix' || !Array.isArray(cells) || cells.length < 3) return []
  let eqIdx = -1
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i]
    if (c.q) return []
    if (c.ch === '=') {
      eqIdx = i
      break
    }
  }
  if (eqIdx <= 0) return []
  const lhs = cells.slice(0, eqIdx).map(c => c.ch).join('')
  if (!SHELL_VAR_NAME_RE.test(lhs)) return []
  const rhsCells = cells.slice(eqIdx + 1)
  const parts = []
  let cur = []
  for (const c of rhsCells) {
    if (c.ch === ':' && !c.q) {
      parts.push(cur)
      cur = []
    } else {
      cur.push(c)
    }
  }
  parts.push(cur)
  const out = []
  for (const partCells of parts) {
    if (hasUnquotedTildeInCells(partCells, dialect)) {
      const partStr = partCells.map(c => c.ch).join('')
      if (partStr) out.push(partStr)
    }
  }
  return out
}

function findInnermostCellBraceSpans(cells, { requireComma = true, allowSequence = true, maxBranches = 64 } = {}) {
  const stack = []
  const spans = []
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]
    if (!cell.brace) continue
    if (cell.ch === '{') {
      if (stack.length > 0) stack[stack.length - 1].hasNested = true
      stack.push({ start: i, commas: [], hasNested: false })
    } else if (cell.ch === ',') {
      if (stack.length > 0) stack[stack.length - 1].commas.push(i)
    } else if (cell.ch === '}') {
      if (stack.length > 0) {
        const top = stack.pop()
        if (!top.hasNested) {
          if (!requireComma || top.commas.length > 0) {
            spans.push({ start: top.start, end: i, commas: top.commas, seq: null })
          } else if (allowSequence) {
            const bodyCells = cells.slice(top.start + 1, i)
            if (bodyCells.every(c => !c.q)) {
              const seq = parseSequenceBody(bodyCells.map(c => c.ch).join(''), maxBranches)
              if (seq) spans.push({ start: top.start, end: i, commas: [], seq })
            }
          }
        }
      }
    }
  }
  return spans
}

function expandCellBraces(cells, {
  maxBranches = 64,
  maxSpans = 64,
  maxDepth = 6,
  requireComma = true,
  allowSequence = true,
} = {}) {
  if (!Array.isArray(cells) || !cells.some(c => c.brace)) {
    return { branches: [cells ?? []], overflowed: false }
  }
  let current = [cells]
  let overflowed = false
  let totalSpans = 0
  for (let depth = 0; depth < maxDepth; depth += 1) {
    let expandedAny = false
    const next = []
    for (const item of current) {
      const spans = findInnermostCellBraceSpans(item, { requireComma, allowSequence, maxBranches })
      if (spans.length === 0) {
        next.push(item)
        continue
      }
      expandedAny = true
      let work = [item]
      for (let sIdx = spans.length - 1; sIdx >= 0; sIdx -= 1) {
        if (totalSpans >= maxSpans) {
          overflowed = true
          break
        }
        totalSpans += 1
        const span = spans[sIdx]
        if (span.seq?.overflowed) overflowed = true
        const nextWork = []
        for (const sub of work) {
          const prefix = sub.slice(0, span.start)
          const suffix = sub.slice(span.end + 1)
          if (span.seq) {
            for (const optStr of span.seq.values) {
              if (next.length + nextWork.length >= maxBranches) {
                overflowed = true
                break
              }
              const optCells = Array.from(optStr, ch => ({ ch, brace: false, q: false }))
              nextWork.push([...prefix, ...optCells, ...suffix])
            }
          } else {
            const boundaries = [span.start, ...span.commas, span.end]
            for (let idx = 0; idx < boundaries.length - 1; idx += 1) {
              if (next.length + nextWork.length >= maxBranches) {
                overflowed = true
                break
              }
              const optCells = sub.slice(boundaries[idx] + 1, boundaries[idx + 1])
              nextWork.push([...prefix, ...optCells, ...suffix])
            }
          }
          if (overflowed) break
        }
        if (nextWork.length > 0) work = nextWork
        if (overflowed) break
      }
      for (const w of work) {
        if (next.length >= maxBranches) {
          overflowed = true
          break
        }
        next.push(w)
      }
      if (overflowed) break
    }
    if (next.length > 0) current = next
    if (overflowed || !expandedAny) break
  }
  const hasRemaining = current.some(
    item => findInnermostCellBraceSpans(item, { requireComma, allowSequence, maxBranches }).length > 0,
  )
  return { branches: current, overflowed: overflowed || hasRemaining }
}

export function isFormUnquotedTilde(tok, form) {
  if (typeof form !== 'string' || !form.startsWith('~')) return false
  if (tok?.unquotedTildeBranches instanceof Set) {
    return tok.unquotedTildeBranches.has(form)
  }
  return Boolean(tok?.hasUnquotedTildePrefix || (tok?.hasUnquotedBraceTilde && form.startsWith('~')))
}

export function isAssignPartUnquotedTilde(tok, part) {
  if (typeof part !== 'string' || !part.startsWith('~')) return false
  if (tok?.unquotedAssignTildeParts instanceof Set) {
    return tok.unquotedAssignTildeParts.has(part)
  }
  return Boolean(tok?.hasUnquotedAssignTilde)
}

export function splitPosixCellsWithIfs(cells, {
  vars,
  addVar,
  dialect = 'posix',
  strictShell = false,
  maxStates = 64,
  maxWords = 8192,
} = {}) {
  if (dialect !== 'posix' || !Array.isArray(cells) || cells.length === 0) {
    return { wordLists: [[]], words: [], hasIfsMultiWord: false, truncated: false }
  }
  let states = [{ words: [], cur: '', hasCur: false }]
  let truncated = false
  const addState = (nextList, st) => {
    if (nextList.length >= maxStates) {
      truncated = true
      return false
    }
    nextList.push(st)
    return true
  }
  const applyUnquotedExpansion = (state, valStr) => {
    const words = [...state.words]
    let cur = state.cur
    let hasCur = state.hasCur
    if (valStr === '') {
      return { words, cur, hasCur }
    }
    const parts = valStr.split(/[ \t\n]+/)
    if (parts.length === 1) {
      return { words, cur: cur + parts[0], hasCur: true }
    }
    if (parts[0] !== '') {
      cur += parts[0]
      hasCur = true
    }
    if (hasCur) {
      words.push(cur)
      cur = ''
      hasCur = false
    }
    for (let p = 1; p < parts.length - 1; p += 1) {
      if (parts[p] !== '') words.push(parts[p])
    }
    const lastPart = parts[parts.length - 1]
    if (lastPart !== '') {
      cur = lastPart
      hasCur = true
    }
    return { words, cur, hasCur }
  }

  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i]
    if (cell.ch === '$' && (cell.qt == null || cell.qt === '"')) {
      const isQuoted = cell.qt === '"'
      const next = cells[i + 1]
      let endIdx = -1
      let expr = ''
      let varNameForUnset = null
      if (next && next.ch === '{' && (!isQuoted || next.qt === '"')) {
        let depth = 1
        let innerQ = null
        for (let j = i + 2; j < cells.length; j += 1) {
          const cj = cells[j]
          if (isQuoted && cj.qt !== '"') break
          if (innerQ === "'") {
            if (cj.ch === "'") innerQ = null
            continue
          }
          if (innerQ === '"') {
            if (cj.ch === '\\' && j + 1 < cells.length) {
              j += 1
              continue
            }
            if (cj.ch === '"') innerQ = null
            continue
          }
          if (cj.ch === '\\' && j + 1 < cells.length) {
            j += 1
            continue
          }
          if (cj.ch === "'" || cj.ch === '"') {
            innerQ = cj.ch
            continue
          }
          if (cj.ch === '{') depth += 1
          else if (cj.ch === '}') {
            depth -= 1
            if (depth === 0) {
              endIdx = j + 1
              expr = cells.slice(i, endIdx).map(c => c.ch).join('')
              const vm = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(expr)
              if (vm) varNameForUnset = vm[1]
              break
            }
          }
        }
      } else if (next && /^[A-Za-z_]/.test(next.ch) && (!isQuoted || next.qt === '"')) {
        let j = i + 1
        while (j < cells.length && /^[A-Za-z0-9_]$/.test(cells[j].ch) && (!isQuoted || cells[j].qt === '"')) {
          j += 1
        }
        endIdx = j
        expr = cells.slice(i, endIdx).map(c => c.ch).join('')
        varNameForUnset = expr.slice(1)
      }
      if (endIdx !== -1 && expr) {
        const res = expandParamString(expr, { vars, addVar, dialect, updateVars: false, strictShell })
        const filtered = varNameForUnset && !vars?.has(varNameForUnset)
          ? res.variants.filter(v => v !== expr)
          : res.variants
        const effectiveVariants = filtered.length > 0 ? filtered : ['']
        const nextStates = []
        for (const st of states) {
          for (const v of effectiveVariants) {
            if (isQuoted) {
              if (!addState(nextStates, { words: [...st.words], cur: st.cur + v, hasCur: true })) break
            } else {
              if (!addState(nextStates, applyUnquotedExpansion(st, v))) break
            }
          }
          if (truncated) break
        }
        states = nextStates
        i = endIdx - 1
        continue
      }
    }

    if (cell.ch === '' && cell.q) {
      for (const st of states) st.hasCur = true
      continue
    }
    for (const st of states) {
      st.cur += cell.ch
      st.hasCur = true
    }
  }

  const wordLists = []
  const wordSet = new Set()
  let hasIfsMultiWord = false
  for (const st of states) {
    const finalWords = st.hasCur ? [...st.words, st.cur] : [...st.words]
    if (finalWords.length !== 1) hasIfsMultiWord = true
    wordLists.push(finalWords)
    for (const w of finalWords) {
      if (wordSet.has(w)) continue
      if (wordSet.size < maxWords) {
        wordSet.add(w)
      } else {
        truncated = true
      }
    }
  }
  return { wordLists, words: [...wordSet], hasIfsMultiWord, truncated }
}

export function applySegmentAssignmentsToVars(seg, {
  vars,
  addVar,
  dialect = 'posix',
  home = homedir(),
  curDirs = [],
  prevDirs = [],
  dirStack = [],
} = {}) {
  const tokens = seg?.tokens
  if (!Array.isArray(tokens) || tokens.length === 0 || !(vars instanceof Map)) return
  const emitVar = typeof addVar === 'function'
    ? addVar
    : (name, val) => {
      if (!SHELL_VAR_NAME_RE.test(name) || val === undefined || val === null) return
      let set = vars.get(name)
      if (!set) {
        if (vars.size >= 64) return
        set = new Set()
        vars.set(name, set)
      }
      if (set.size < 16) set.add(String(val).slice(0, 4096))
    }

  const expandAssignRhsWithTilde = (tok, rhs) => {
    const rhsVariants = rhs.includes('$')
      ? expandParamString(rhs, { vars, addVar: emitVar, dialect, updateVars: false }).variants
      : [rhs]
    const out = []
    for (const rv of rhsVariants) {
      if (typeof rv !== 'string') continue
      const hasTildeAssign = rv.includes('~') && (
        tok?.hasUnquotedAssignTilde
        || (tok?.unquotedAssignTildeParts?.size > 0)
      )
      if (!hasTildeAssign) {
        out.push(rv)
        continue
      }
      const parts = rv.split(':')
      if (parts.length === 1) {
        if (isAssignPartUnquotedTilde(tok, rv)) {
          out.push(...expandShellTilde(rv, { allowTilde: true, home, curDirs, prevDirs, dirStack }))
        } else {
          out.push(rv)
        }
        continue
      }
      let combos = ['']
      for (let pIdx = 0; pIdx < parts.length; pIdx += 1) {
        const part = parts[pIdx]
        const allowPart = isAssignPartUnquotedTilde(tok, part)
        const partOpts = allowPart
          ? expandShellTilde(part, { allowTilde: true, home, curDirs, prevDirs, dirStack })
          : [part]
        const nextCombos = []
        const sep = pIdx === 0 ? '' : ':'
        for (const baseStr of combos) {
          for (const opt of partOpts) {
            if (nextCombos.length >= 16) break
            nextCombos.push(`${baseStr}${sep}${opt}`)
          }
          if (nextCombos.length >= 16) break
        }
        if (nextCombos.length > 0) combos = nextCombos
      }
      out.push(...combos)
    }
    return [...new Set(out)]
  }

  let seenCommand = false
  let seenAssignPrefix = false
  let assignPrefixName = ''
  let isReadonlyDecl = false
  let uncertainAssignPrefix = false
  let skipNextFuncName = false
  const isUncertainAssignSeg = Boolean(
    seg.precededByCondOp
    || seg.precededByPipe
    || seg.followedByPipe
    || seg.followedByBackground
    || (seg.subshellDepth ?? 0) > 0
    || (seg.controlDepth ?? 0) > 0,
  )
  const segHasTrailingCommand = (startIdx) => {
    for (let k = startIdx + 1; k < tokens.length; k += 1) {
      if (!SHELL_ASSIGN_RE.test(tokens[k]?.dequoted ?? '')) return true
    }
    return false
  }
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx]
    if (tok?.expandableDollars?.size > 0) {
      const paramAddVar = (varName, val) => {
        emitVar(varName, val)
      }
      const pBranches = [...new Set([
        tok.rawDequoted,
        ...(tok.rawBraceBranches ?? []),
        ...(tok.braceBranches ?? []),
        tok.dequoted,
      ].filter(Boolean))]
      for (const b of pBranches) {
        if (typeof b === 'string' && b.includes('$')) {
          expandParamString(b, { vars, addVar: paramAddVar, dialect, updateVars: true })
        }
      }
    }

    const lower = String(tok?.dequoted ?? '').toLowerCase()
    if (skipNextFuncName) {
      skipNextFuncName = false
      if (tok?.dequoted !== '{') continue
    }
    if (!seenCommand && SHELL_ASSIGN_PREFIXES.has(lower)) {
      seenAssignPrefix = true
      assignPrefixName = lower
      if (lower === 'readonly') isReadonlyDecl = true
      if (lower === 'local') uncertainAssignPrefix = true
      continue
    }
    if (
      !seenCommand
      && dialect === 'posix'
      && !tok?.hasQuotesOrEscapes
      && !tok?.hasNonSystemDollar
      && (tok?.braceBranches?.length ?? 1) <= 1
      && SHELL_COMPOUND_PREFIXES.has(lower)
    ) {
      if (lower === 'function') skipNextFuncName = true
      continue
    }
    if (
      dialect === 'pwsh'
      && !seenCommand
      && tokens[idx + 1]?.dequoted === '='
      && tokens[idx + 2]
    ) {
      const pwshVar = PWSH_VAR_TOKEN_RE.exec(tok?.dequoted ?? '')?.[1]
      if (pwshVar) {
        const rhsRes = expandParamString(tokens[idx + 2].dequoted, { vars, addVar: emitVar, dialect, updateVars: false })
        for (const rv of rhsRes.variants) emitVar(pwshVar, rv)
      }
      continue
    }
    if (dialect === 'posix' && (!seenCommand || seenAssignPrefix)) {
      const rawDeq = tok?.dequoted ?? ''
      if (seenAssignPrefix && (rawDeq.startsWith('-') || rawDeq.startsWith('+')) && rawDeq !== '--' && !SHELL_ASSIGN_RE.test(rawDeq)) {
        if (/^-[A-Za-z]*r[A-Za-z]*$/.test(rawDeq)) isReadonlyDecl = true
        if (!/^-[xrg]+$/.test(rawDeq)) uncertainAssignPrefix = true
        continue
      }
      const cands = [...new Set([
        tok?.rawDequoted,
        ...(tok?.rawBraceBranches ?? []),
        ...(tok?.braceBranches ?? []),
        tok?.dequoted,
      ].filter(Boolean))]
      let matchedAssign = false
      const prefixOnly = !seenAssignPrefix && segHasTrailingCommand(idx)
      for (const cand of cands) {
        const am = SHELL_ASSIGN_RE.exec(cand)
        if (!am) continue
        matchedAssign = true
        const [, varName, rhs] = am
        const wasSetBefore = vars.has(varName)
        if ((isUncertainAssignSeg || prefixOnly || (seenAssignPrefix && uncertainAssignPrefix)) && !wasSetBefore) {
          emitVar(varName, '')
        }
        for (const resolvedVal of expandAssignRhsWithTilde(tok, rhs)) {
          emitVar(varName, resolvedVal)
        }
      }
      if (matchedAssign) continue
      if (seenAssignPrefix && (assignPrefixName === 'readonly' || isReadonlyDecl) && SHELL_VAR_NAME_RE.test(rawDeq)) {
        if (!vars.has(rawDeq)) {
          emitVar(rawDeq, '')
        }
        continue
      }
    }
    if (!seenCommand) seenCommand = true
  }

  let forOffset = 0
  while (
    forOffset < tokens.length
    && tokens[forOffset].dequoted.toLowerCase() !== 'select'
    && SHELL_COMPOUND_PREFIXES.has(tokens[forOffset].dequoted.toLowerCase())
  ) {
    forOffset += 1
  }
  if (
    dialect === 'posix'
    && tokens.length >= forOffset + 4
    && (tokens[forOffset].dequoted === 'for' || tokens[forOffset].dequoted === 'select')
    && SHELL_VAR_NAME_RE.test(tokens[forOffset + 1].dequoted)
    && tokens[forOffset + 2].dequoted === 'in'
  ) {
    const loopVar = tokens[forOffset + 1].dequoted
    for (const wordTok of tokens.slice(forOffset + 3)) {
      const loopVals = new Set([wordTok.dequoted, ...(wordTok.braceBranches ?? [])])
      if (wordTok.expandableDollars?.size > 0) {
        const rawLoopCands = [
          wordTok.rawDequoted,
          ...(wordTok.rawBraceBranches ?? []),
          ...(wordTok.braceBranches ?? []),
          wordTok.dequoted,
        ].filter(Boolean)
        for (const b of new Set(rawLoopCands)) {
          if (!b.includes('$')) continue
          const expRes = expandParamString(b, { vars, addVar: emitVar, dialect, updateVars: false })
          for (const v of expRes.variants) {
            if (v !== undefined && v !== null) loopVals.add(v)
          }
        }
      }
      if (wordTok.hasUnquotedDollar) {
        const cellRes = (wordTok.unquotedBraces?.size > 0 && Array.isArray(wordTok.cells))
          ? expandCellBraces(wordTok.cells, { maxBranches: 64, maxSpans: 64, maxDepth: 6, requireComma: true, allowSequence: true })
          : { branches: [wordTok.cells ?? []] }
        for (const cb of cellRes.branches) {
          const ifsRes = splitPosixCellsWithIfs(cb, { vars, addVar: emitVar, dialect })
          for (const iw of ifsRes.words) loopVals.add(iw)
        }
      }
      for (const val of loopVals) {
        if (val === undefined || val === null) continue
        if (isFormUnquotedTilde(wordTok, val)) {
          for (const exp of expandShellTilde(val, { allowTilde: true, home, curDirs, prevDirs, dirStack })) {
            emitVar(loopVar, exp)
          }
        } else {
          emitVar(loopVar, val)
        }
      }
    }
  }
}

export function parseShellSegments(text, {
  dialect = 'posix',
  env = {},
  strictShell = false,
  initialVars,
  initialNesting,
} = {}) {
  const startNesting = {
    subshellDepth: Number(initialNesting?.subshellDepth ?? 0) || 0,
    controlDepth: Number(initialNesting?.controlDepth ?? 0) || 0,
    caseDepth: Number(initialNesting?.caseDepth ?? 0) || 0,
    braceGroupDepth: Number(initialNesting?.braceGroupDepth ?? 0) || 0,
  }
  if (typeof text !== 'string' || text.trim() === '') {
    const empty = []
    empty.unresolvableReason = null
    empty.vars = new Map()
    empty.nesting = startNesting
    if (initialVars instanceof Map) {
      for (const [k, v] of initialVars.entries()) {
        if (SHELL_VAR_NAME_RE.test(k) && v instanceof Set) {
          empty.vars.set(k, new Set(v))
        }
      }
    }
    return empty
  }
  const homeVal = typeof env.HOME === 'string' && env.HOME !== '' ? env.HOME : homedir()
  const dshVal = typeof env.DSH_HOME === 'string' && env.DSH_HOME !== '' ? env.DSH_HOME : dshHomeOf(process.env.DSH_HOME)
  const pwdVal = typeof env.PWD === 'string' ? env.PWD : ''
  const oldPwdVal = typeof env.OLDPWD === 'string' ? env.OLDPWD : ''
  const tmpVal = typeof env.TMPDIR === 'string' && env.TMPDIR !== '' ? env.TMPDIR : tmpdir()

  let preExpanded = stripShellLineContinuations(text, dialect).replace(/\r\n/g, '\n')
  if (dialect === 'pwsh') {
    preExpanded = preExpanded
      .replace(/\$env:HOME\b/gi, homeVal)
      .replace(/\$env:DSH_HOME\b/gi, dshVal)
      .replace(/\$env:PWD\b/gi, pwdVal)
      .replace(/\$env:TMPDIR\b/gi, tmpVal)
  }

  const rawSegments = []
  let tokens = []
  let redirects = []
  let bufDequoted = ''
  let bufRaw = ''
  let bufCells = []
  let unquotedBraces = new Set()
  let expandableDollars = new Set()
  let nonSystemDollar = false
  let hasUnquotedDollar = false
  let hasUnquotedGlob = false
  let hasUnquotedExtglob = false
  let wordHasQuotesOrEscapes = false
  let quoteHasContent = false
  let segHasStdinRedirect = false
  let nextPrecededByPipe = false
  let segPrecededByPipe = false
  let segPrecededByCondOp = false
  let nextPrecededByCondOp = false
  let subshellDepth = startNesting.subshellDepth
  let pendingSubshellEnter = 0
  let segDefinesFunction = null
  let braceKinds = []
  let inWord = false
  let quote = null
  let pendingRedirect = false
  let unresolvableReason = null

  const flagUnresolvable = (reason) => {
    if (strictShell && !unresolvableReason) {
      unresolvableReason = reason
    }
  }

  const appendDequoted = (str, { brace = false, q = false, qt = null } = {}) => {
    bufDequoted += str
    for (let k = 0; k < str.length; k += 1) {
      bufCells.push({ ch: str[k], brace, q, qt })
    }
  }

  const appendEmptyQuoteCell = (qt = '"') => {
    bufCells.push({ ch: '', brace: false, q: true, qt })
  }

  const resetWord = () => {
    bufDequoted = ''
    bufRaw = ''
    bufCells = []
    unquotedBraces = new Set()
    expandableDollars = new Set()
    nonSystemDollar = false
    hasUnquotedDollar = false
    hasUnquotedGlob = false
    hasUnquotedExtglob = false
    wordHasQuotesOrEscapes = false
    quoteHasContent = false
    braceKinds = []
    inWord = false
  }

  const pushWord = () => {
    if (!inWord) return
    const entry = {
      dequoted: bufDequoted,
      rawPreserved: bufRaw,
      cells: bufCells,
      unquotedBraces,
      expandableDollars,
      hasNonSystemDollar: nonSystemDollar,
      hasUnquotedDollar,
      hasUnquotedGlob,
      hasUnquotedExtglob,
      hasQuotesOrEscapes: Boolean(wordHasQuotesOrEscapes),
    }
    if (pendingRedirect) {
      redirects.push(entry)
      pendingRedirect = false
    } else {
      tokens.push(entry)
    }
    resetWord()
  }

  const pushSegment = ({
    pipedNext = false,
    condNext = false,
    bgOut = false,
    subshellExitDelta = 0,
  } = {}) => {
    pushWord()
    if (tokens.length > 0 || redirects.length > 0) {
      rawSegments.push({
        tokens,
        redirects,
        precededByPipe: segPrecededByPipe,
        followedByPipe: pipedNext,
        precededByCondOp: segPrecededByCondOp,
        followedByBackground: bgOut,
        hasStdinRedirect: segHasStdinRedirect,
        subshellEnterCount: pendingSubshellEnter,
        subshellExitCount: subshellExitDelta,
        subshellDepth,
        definesFunction: segDefinesFunction,
      })
      pendingSubshellEnter = 0
    } else if (subshellExitDelta > 0 && rawSegments.length > 0) {
      rawSegments[rawSegments.length - 1].subshellExitCount += subshellExitDelta
    }
    tokens = []
    redirects = []
    pendingRedirect = false
    segHasStdinRedirect = false
    segDefinesFunction = null
    segPrecededByPipe = pipedNext || nextPrecededByPipe
    nextPrecededByPipe = false
    segPrecededByCondOp = condNext || nextPrecededByCondOp
    nextPrecededByCondOp = false
  }

  const recordDollarVarType = (str, dollarIdx, q) => {
    if (str[dollarIdx + 1] === '{') {
      const closeIdx = findMatchingParamBrace(str, dollarIdx + 1)
      if (closeIdx === -1) {
        nonSystemDollar = true
        flagUnresolvable('Unclosed shell parameter expansion near protected scope.')
        return
      }
      const inner = str.slice(dollarIdx + 2, closeIdx)
      if (dialect === 'posix') {
        if (strictShell) {
          nonSystemDollar = true
          flagUnresolvable('Shell parameter expansion (${...}) is blocked near protected scope.')
          return
        }
        const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-=+?])([\s\S]*))?$/.exec(inner)
        if (!m || m[1] === '_') {
          nonSystemDollar = true
          flagUnresolvable('Unsupported shell parameter modifier near protected scope.')
          return
        }
        if (m[1] !== 'HOME' && m[1] !== 'DSH_HOME') nonSystemDollar = true
      } else {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(inner)
        if (!m) {
          nonSystemDollar = true
          flagUnresolvable('Unsupported PowerShell parameter expansion near protected scope.')
          return
        }
        if (m[1] !== 'HOME' && m[1] !== 'DSH_HOME') nonSystemDollar = true
      }
      return
    }
    const varMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(str.slice(dollarIdx + 1))
    if (varMatch) {
      if (strictShell && dialect === 'posix') {
        nonSystemDollar = true
        flagUnresolvable(`Shell variable expansion "$${varMatch[0]}" is blocked near protected scope.`)
        return
      }
      if (varMatch[0] === '_') {
        nonSystemDollar = true
        flagUnresolvable('Special shell parameter $_ is blocked near protected scope.')
      } else if (varMatch[0] !== 'HOME' && varMatch[0] !== 'DSH_HOME') {
        nonSystemDollar = true
      }
      return
    }
    if (dialect === 'posix') {
      const bareErr = checkBareDollarStrict(str, dollarIdx, q)
      if (bareErr) {
        nonSystemDollar = true
        flagUnresolvable(bareErr)
      }
    }
  }

  for (let i = 0; i < preExpanded.length; i += 1) {
    const ch = preExpanded[i]
    if (quote === "'") {
      if (ch === "'") {
        if (!quoteHasContent) appendEmptyQuoteCell("'")
        quote = null
      } else {
        appendDequoted(ch, { q: true, qt: "'" })
        quoteHasContent = true
        bufRaw += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        if (!quoteHasContent) appendEmptyQuoteCell('"')
        quote = null
        continue
      }
      if (dialect === 'posix' && ch === '\\' && i + 1 < preExpanded.length) {
        const next = preExpanded[i + 1]
        if ('"\\$`\n'.includes(next)) {
          if (next !== '\n') {
            appendDequoted(next, { q: true, qt: '"' })
            quoteHasContent = true
          }
          bufRaw += ch + next
          i += 1
          continue
        }
      }
      if (dialect === 'pwsh' && ch === '`' && i + 1 < preExpanded.length) {
        const next = preExpanded[i + 1]
        appendDequoted(next, { q: true, qt: '"' })
        quoteHasContent = true
        bufRaw += ch + next
        i += 1
        continue
      }
      if (dialect === 'posix' && ch === '`') {
        flagUnresolvable('Command substitution in shell command is blocked near protected scope.')
      }
      if (ch === '$') {
        if (preExpanded[i + 1] === '(') {
          flagUnresolvable('Command substitution in shell command is blocked near protected scope.')
        } else if (dialect === 'posix' && preExpanded[i + 1] === '[') {
          flagUnresolvable('Arithmetic expansion in shell command is blocked near protected scope.')
        } else {
          expandableDollars.add(bufDequoted.length)
          recordDollarVarType(preExpanded, i, '"')
        }
      }
      appendDequoted(ch, { q: true, qt: '"' })
      quoteHasContent = true
      bufRaw += ch
      continue
    }

    if (quote === null && !inWord && ch === '#') {
      while (i + 1 < preExpanded.length && preExpanded[i + 1] !== '\n') {
        i += 1
      }
      continue
    }
    if (dialect === 'pwsh' && quote === null && ch === '<' && preExpanded[i + 1] === '#') {
      flagUnresolvable('PowerShell block comment <# ... #> is blocked near protected scope.')
      const endIdx = preExpanded.indexOf('#>', i + 2)
      if (endIdx === -1) break
      i = endIdx + 1
      continue
    }
    if (dialect === 'posix' && ch === '$' && preExpanded[i + 1] === "'") {
      inWord = true
      wordHasQuotesOrEscapes = true
      const decoded = decodeAnsiCSequence(preExpanded, i + 2)
      if (decoded.unterminated) {
        flagUnresolvable('Unterminated ANSI-C quote in shell command near protected scope.')
      }
      if (decoded.dequoted.length > 0) {
        appendDequoted(decoded.dequoted, { q: true, qt: "$'" })
      } else {
        appendEmptyQuoteCell("$'")
      }
      bufRaw += decoded.rawPreserved
      i = decoded.nextIndex
      continue
    }
    if (dialect === 'posix' && ch === '$' && preExpanded[i + 1] === '"') {
      quote = '"'
      quoteHasContent = false
      inWord = true
      wordHasQuotesOrEscapes = true
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      quoteHasContent = false
      inWord = true
      wordHasQuotesOrEscapes = true
      continue
    }
    if (dialect === 'posix' && ch === '\\' && i + 1 < preExpanded.length) {
      const next = preExpanded[i + 1]
      inWord = true
      wordHasQuotesOrEscapes = true
      if (next !== '\n') {
        appendDequoted(next, { q: true, qt: '\\' })
        bufRaw += ch + next
      }
      i += 1
      continue
    }
    if (dialect === 'pwsh' && ch === '`' && i + 1 < preExpanded.length) {
      const next = preExpanded[i + 1]
      inWord = true
      wordHasQuotesOrEscapes = true
      appendDequoted(next, { q: true, qt: '`' })
      bufRaw += ch + next
      i += 1
      continue
    }
    if (ch === '(') {
      if (
        dialect === 'posix'
        && inWord
        && !braceKinds.includes('param')
        && /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=$/.test(bufDequoted)
      ) {
        flagUnresolvable('Bash array assignment is blocked near protected scope.')
      }
      const funcNameCand = inWord && tokens.length === 0 && !wordHasQuotesOrEscapes && SHELL_VAR_NAME_RE.test(bufDequoted)
        ? bufDequoted
        : (!inWord && tokens.length === 1 && SHELL_VAR_NAME_RE.test(tokens[0].dequoted) ? tokens[0].dequoted : null)
      if (dialect === 'posix' && funcNameCand) {
        let k = i + 1
        while (k < preExpanded.length && (preExpanded[k] === ' ' || preExpanded[k] === '\t')) k += 1
        if (preExpanded[k] === ')') {
          pushWord()
          segDefinesFunction = funcNameCand
          i = k
          continue
        }
      }
      pushSegment()
      if (dialect === 'posix') {
        subshellDepth += 1
        pendingSubshellEnter += 1
      }
      continue
    }
    if (ch === ')') {
      if (dialect === 'posix' && subshellDepth > 0) {
        pushSegment({ subshellExitDelta: 1 })
        subshellDepth -= 1
      } else {
        pushSegment()
      }
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      pushSegment()
      continue
    }
    if (dialect === 'posix' && ch === '`') {
      flagUnresolvable('Command substitution in shell command is blocked near protected scope.')
      pushSegment()
      continue
    }
    if (ch === '$' && preExpanded[i + 1] === '(') {
      flagUnresolvable('Command substitution in shell command is blocked near protected scope.')
      pushSegment()
      i += 1
      continue
    }
    if (dialect === 'pwsh' && ch === '@' && preExpanded[i + 1] === '(') {
      flagUnresolvable('PowerShell subexpression @(...) is blocked near protected scope.')
      pushSegment()
      i += 1
      continue
    }
    if (dialect === 'posix' && ch === '$' && preExpanded[i + 1] === '[') {
      flagUnresolvable('Arithmetic expansion in shell command is blocked near protected scope.')
      inWord = true
      wordHasQuotesOrEscapes = true
      appendDequoted('$[', { q: true })
      bufRaw += '$['
      i += 1
      continue
    }
    if (dialect === 'posix' && ch === '$' && preExpanded[i + 1] === '{') {
      inWord = true
      wordHasQuotesOrEscapes = true
      hasUnquotedDollar = true
      braceKinds.push('param')
      expandableDollars.add(bufDequoted.length)
      recordDollarVarType(preExpanded, i, null)
      appendDequoted('${', { q: true })
      bufRaw += '${'
      i += 1
      continue
    }
    if (dialect === 'posix' && ch === '&' && preExpanded[i + 1] === '>') {
      pushWord()
      i += 1
      if (preExpanded[i + 1] === '>') i += 1
      pendingRedirect = true
      continue
    }
    if (ch === '&' || ch === '|') {
      const next = preExpanded[i + 1]
      const isPipe = ch === '|' && next !== '|'
      const isCond = (ch === '&' && next === '&') || (ch === '|' && next === '|')
      const isBg = ch === '&' && next !== '&'
      if (next === ch || (ch === '|' && next === '&')) i += 1
      pushSegment({ pipedNext: isPipe, condNext: isCond, bgOut: isBg })
      continue
    }
    if (ch === '>' || ch === '<') {
      if (preExpanded[i + 1] === '(') {
        flagUnresolvable('Process substitution in shell command is blocked near protected scope.')
      } else if (ch === '<' && preExpanded[i + 1] === '<') {
        flagUnresolvable('Here-document or here-string in shell command is blocked near protected scope.')
      }
      const isFdPrefix = dialect === 'posix' && inWord && !wordHasQuotesOrEscapes && /^\d+$/.test(bufRaw)
      const fdNum = isFdPrefix ? bufRaw : ''
      if (isFdPrefix) {
        resetWord()
      } else {
        pushWord()
      }
      if (ch === '<' && (fdNum === '' || fdNum === '0')) {
        segHasStdinRedirect = true
      }
      if (preExpanded[i + 1] === ch) {
        i += 1
        if (ch === '<' && preExpanded[i + 1] === '<') i += 1
      } else if (
        preExpanded[i + 1] === '&'
        || (ch === '<' && preExpanded[i + 1] === '>')
        || (ch === '>' && preExpanded[i + 1] === '|')
      ) {
        i += 1
      }
      pendingRedirect = true
      continue
    }
    if ((ch === ' ' || ch === '\t') && !braceKinds.includes('param')) {
      pushWord()
      continue
    }
    inWord = true
    if (ch === '$') {
      wordHasQuotesOrEscapes = true
      hasUnquotedDollar = true
      expandableDollars.add(bufDequoted.length)
      recordDollarVarType(preExpanded, i, null)
    }
    if (ch === '*' || ch === '?' || ch === '[') {
      hasUnquotedGlob = true
    }
    if (dialect === 'posix' && '@+*?!'.includes(ch) && preExpanded[i + 1] === '(') {
      hasUnquotedExtglob = true
      flagUnresolvable('Extended shell globbing is blocked near protected scope.')
    }
    let isBraceChar = false
    if (dialect === 'posix') {
      if (ch === '{') {
        braceKinds.push('brace')
        unquotedBraces.add(bufDequoted.length)
        isBraceChar = true
      } else if (ch === ',' && braceKinds.at(-1) === 'brace') {
        unquotedBraces.add(bufDequoted.length)
        isBraceChar = true
      } else if (ch === '}' && braceKinds.length > 0) {
        const kind = braceKinds.pop()
        if (kind === 'brace') {
          unquotedBraces.add(bufDequoted.length)
          isBraceChar = true
        }
      }
    }
    appendDequoted(ch, { brace: isBraceChar, q: ch === '$' })
    bufRaw += ch
  }
  if (quote !== null) {
    flagUnresolvable('Unclosed quote in shell command near protected scope.')
  }
  pushSegment()

  const vars = new Map()
  if (initialVars instanceof Map) {
    for (const [k, v] of initialVars.entries()) {
      if (SHELL_VAR_NAME_RE.test(k) && v instanceof Set) {
        vars.set(k, new Set(v))
      }
    }
  }
  const addVar = (name, value) => {
    if (!SHELL_VAR_NAME_RE.test(name)) return
    const val = String(value ?? '').slice(0, 4096)
    let set = vars.get(name)
    if (!set) {
      if (vars.size >= 64) {
        flagUnresolvable('Shell variable count limit exceeded near protected scope.')
        return
      }
      set = new Set()
      vars.set(name, set)
    }
    if (!set.has(val)) {
      if (set.size >= 16) {
        flagUnresolvable('Shell variable value limit exceeded near protected scope.')
        return
      }
      set.add(val)
    }
  }

  vars.set('HOME', new Set([homeVal.slice(0, 4096)]))
  vars.set('DSH_HOME', new Set([dshVal.slice(0, 4096)]))
  if (pwdVal) vars.set('PWD', new Set([pwdVal.slice(0, 4096)]))
  if (oldPwdVal) vars.set('OLDPWD', new Set([oldPwdVal.slice(0, 4096)]))
  vars.set('TMPDIR', new Set([tmpVal.slice(0, 4096)]))
  for (const [k, v] of Object.entries(env)) {
    if (SHELL_VAR_NAME_RE.test(k) && typeof v === 'string') {
      if (k === 'HOME' || k === 'DSH_HOME' || k === 'PWD' || k === 'OLDPWD' || k === 'TMPDIR') continue
      addVar(k, v)
    }
  }

  const expandToken = (tok, { updateVars = false } = {}) => {
    const allowDollarExpand = tok.expandableDollars?.size > 0
    let rawBranches = [tok.dequoted]
    if (dialect === 'posix' && tok.unquotedBraces?.size > 0) {
      const braceRes = expandBraceAlternationsWithMeta(tok.dequoted, {
        unquotedMask: tok.unquotedBraces,
        requireComma: true,
        allowSequence: true,
        allowFallback: !strictShell,
      })
      if (strictShell && braceRes.overflowed) {
        flagUnresolvable('Brace expansion limit exceeded near protected scope.')
      }
      rawBranches = braceRes.branches
    }

    const primaryRes = allowDollarExpand
      ? expandParamString(tok.dequoted, { vars, addVar, dialect, updateVars: false, strictShell })
      : { primary: tok.dequoted, variants: [tok.dequoted], unresolvableReason: null }
    if (primaryRes.unresolvableReason) flagUnresolvable(primaryRes.unresolvableReason)
    const dequoted = primaryRes.primary

    const rawPreserved = allowDollarExpand
      ? expandParamString(tok.rawPreserved, { vars, addVar, dialect, updateVars: false, strictShell }).primary
      : tok.rawPreserved

    const branchSet = new Set()
    let truncated = false
    const addBranch = (val) => {
      if (branchSet.has(val)) return true
      if (branchSet.size >= 64) {
        truncated = true
        return false
      }
      branchSet.add(val)
      return true
    }
    addBranch(dequoted)
    for (const pv of primaryRes.variants) {
      if (!addBranch(pv)) break
    }
    if (!truncated) {
      for (let idx = 0; idx < rawBranches.length; idx += 1) {
        const branch = rawBranches[idx]
        if (allowDollarExpand) {
          const res = expandParamString(branch, {
            vars,
            addVar,
            dialect,
            updateVars,
            strictShell,
          })
          if (res.unresolvableReason) flagUnresolvable(res.unresolvableReason)
          if (!addBranch(res.primary)) break
          for (const v of res.variants) {
            if (!addBranch(v)) break
          }
          if (truncated) break
        } else if (!addBranch(branch)) {
          break
        }
      }
    }
    const unquotedTildeBranches = new Set()
    const unquotedAssignTildeParts = new Set()
    let cellBranches = [tok.cells ?? []]
    let allCellBranchesHaveUnquotedTilde = false
    if (tok.cells?.some(c => c.ch === '~') || (allowDollarExpand && tok.hasUnquotedDollar)) {
      const cellRes = (dialect === 'posix' && tok.unquotedBraces?.size > 0)
        ? expandCellBraces(tok.cells, {
          maxBranches: 64,
          maxSpans: 64,
          maxDepth: 6,
          requireComma: true,
          allowSequence: true,
        })
        : { branches: [tok.cells ?? []], overflowed: false }
      cellBranches = cellRes.branches
      allCellBranchesHaveUnquotedTilde = cellBranches.length > 0
      for (const cb of cellBranches) {
        const branchStr = cb.map(c => c.ch).join('')
        const isUnqBranch = hasUnquotedTildeInCells(cb, dialect)
        if (!isUnqBranch) allCellBranchesHaveUnquotedTilde = false
        const assignParts = dialect === 'posix' ? extractUnquotedAssignTildeParts(cb, dialect) : []
        if (allowDollarExpand) {
          if (isUnqBranch) {
            unquotedTildeBranches.add(branchStr)
            const bRes = expandParamString(branchStr, { vars, addVar, dialect, updateVars: false, strictShell })
            unquotedTildeBranches.add(bRes.primary)
            for (const v of bRes.variants) unquotedTildeBranches.add(v)
          }
          for (const ap of assignParts) {
            unquotedAssignTildeParts.add(ap)
            if (ap.includes('$')) {
              const apRes = expandParamString(ap, { vars, addVar, dialect, updateVars: false, strictShell })
              unquotedAssignTildeParts.add(apRes.primary)
              for (const v of apRes.variants) unquotedAssignTildeParts.add(v)
            }
          }
        } else {
          if (isUnqBranch) unquotedTildeBranches.add(branchStr)
          for (const ap of assignParts) unquotedAssignTildeParts.add(ap)
        }
      }
      if (cellRes.overflowed && !strictShell && tok.cells?.[0]?.ch === '~' && !tok.cells[0]?.q) {
        for (const rb of rawBranches) {
          if (rb.startsWith('~')) unquotedTildeBranches.add(rb)
        }
      }
    }

    let ifsWords = []
    let ifsWordLists = []
    let hasIfsMultiWord = false
    let ifsTruncated = false
    if (dialect === 'posix' && tok.hasUnquotedDollar) {
      const ifsSet = new Set()
      for (const cb of cellBranches) {
        const ifsRes = splitPosixCellsWithIfs(cb, { vars, addVar, dialect, strictShell, maxWords: 8192 })
        if (ifsRes.hasIfsMultiWord) hasIfsMultiWord = true
        if (ifsRes.truncated) ifsTruncated = true
        for (const wl of ifsRes.wordLists) {
          if (ifsWordLists.length < 64) ifsWordLists.push(wl)
          else ifsTruncated = true
        }
        for (const w of ifsRes.words) {
          if (ifsSet.has(w)) continue
          if (ifsSet.size < 8192) ifsSet.add(w)
          else ifsTruncated = true
        }
      }
      ifsWords = [...ifsSet]
    }

    if ((truncated || ifsTruncated) && strictShell) {
      flagUnresolvable(ifsTruncated
        ? 'Shell $IFS word-splitting limit exceeded near protected scope.'
        : 'Shell token expansion variant limit exceeded near protected scope.')
    }
    const hasUnquotedTildePrefix = cellBranches.length <= 1
      ? (unquotedTildeBranches.size > 0 && unquotedTildeBranches.has(dequoted))
      : allCellBranchesHaveUnquotedTilde
    const hasUnquotedBraceTilde = cellBranches.length > 1 && unquotedTildeBranches.size > 0
    const hasUnquotedAssignTilde = unquotedAssignTildeParts.size > 0
    return {
      dequoted,
      rawPreserved,
      cells: tok.cells,
      unquotedBraces: tok.unquotedBraces,
      braceBranches: [...branchSet].slice(0, 64),
      rawBraceBranches: rawBranches,
      rawDequoted: tok.dequoted,
      expandableDollars: tok.expandableDollars,
      hasNonSystemDollar: tok.hasNonSystemDollar,
      hasUnquotedDollar: tok.hasUnquotedDollar,
      ifsWords,
      ifsWordLists,
      hasIfsMultiWord,
      hasUnquotedGlob: tok.hasUnquotedGlob,
      hasUnquotedExtglob: tok.hasUnquotedExtglob,
      hasUnquotedTildePrefix,
      hasUnquotedBraceTilde,
      hasUnquotedAssignTilde,
      unquotedTildeBranches,
      unquotedAssignTildeParts,
      hasQuotesOrEscapes: Boolean(tok.hasQuotesOrEscapes),
    }
  }

  let controlDepth = startNesting.controlDepth
  let caseDepth = startNesting.caseDepth
  let braceGroupDepth = startNesting.braceGroupDepth
  let pipelineSegments = []
  const expandedSegments = []
  for (const seg of rawSegments) {
    const outTokens = []
    let seenCommand = false
    let seenAssignPrefix = false
    let assignPrefixName = ''
    let isReadonlyDecl = false
    let uncertainAssignPrefix = false
    let skipNextFuncName = false
    let definesFunc = seg.definesFunction
    const isUncertainAssignSeg = Boolean(
      seg.precededByCondOp
      || seg.precededByPipe
      || seg.followedByPipe
      || seg.followedByBackground
      || (seg.subshellDepth ?? 0) > 0
      || controlDepth > 0,
    )
    const segHasTrailingCommand = (startIdx) => {
      for (let k = startIdx + 1; k < seg.tokens.length; k += 1) {
        if (!SHELL_ASSIGN_RE.test(seg.tokens[k]?.dequoted ?? '')) return true
      }
      return false
    }
    for (let idx = 0; idx < seg.tokens.length; idx += 1) {
      const tok = seg.tokens[idx]
      const expandedTok = expandToken(tok, { updateVars: true })
      outTokens.push(expandedTok)

      const lower = expandedTok.dequoted.toLowerCase()
      if (skipNextFuncName) {
        skipNextFuncName = false
        if (expandedTok.dequoted !== '{') {
          if (!definesFunc && SHELL_VAR_NAME_RE.test(expandedTok.dequoted)) {
            definesFunc = expandedTok.dequoted
          }
          continue
        }
      }
      if (!seenCommand && SHELL_ASSIGN_PREFIXES.has(lower)) {
        seenAssignPrefix = true
        assignPrefixName = lower
        if (lower === 'readonly') isReadonlyDecl = true
        if (lower === 'local') uncertainAssignPrefix = true
        continue
      }
      if (
        !seenCommand
        && dialect === 'posix'
        && !tok.hasQuotesOrEscapes
        && !tok.hasNonSystemDollar
        && (expandedTok.braceBranches?.length ?? 1) <= 1
        && SHELL_COMPOUND_PREFIXES.has(lower)
      ) {
        if (lower === 'function') skipNextFuncName = true
        continue
      }
      if (
        dialect === 'pwsh'
        && !seenCommand
        && seg.tokens[idx + 1]?.dequoted === '='
        && seg.tokens[idx + 2]
      ) {
        const pwshVar = PWSH_VAR_TOKEN_RE.exec(tok.dequoted)?.[1]
        if (pwshVar) {
          const rhsRes = expandParamString(seg.tokens[idx + 2].dequoted, { vars, addVar, dialect, updateVars: false, strictShell })
          for (const rv of rhsRes.variants) addVar(pwshVar, rv)
        }
        continue
      }
      const handleSpecialAssign = (tokObj) => {
        const cands = [tokObj.dequoted, ...(tokObj.braceBranches ?? [])]
        for (const cand of cands) {
          const idxMatch = SHELL_INDEXED_ASSIGN_RE.exec(cand)
          if (idxMatch) {
            flagUnresolvable('Indexed or associative array assignment is blocked near protected scope.')
            return true
          }
          const appMatch = SHELL_APPEND_RE.exec(cand)
          if (appMatch) {
            const [, varName, rhs] = appMatch
            if (isDangerousEnvVar(varName)) {
              flagUnresolvable(`Dangerous shell environment assignment "${varName}" is blocked near protected scope.`)
            }
            flagUnresolvable('Shell append assignment (+=) is blocked near protected scope.')
            const prevSet = vars.get(varName)
            if (prevSet instanceof Set && prevSet.size > 0) {
              for (const prevVal of [...prevSet]) {
                addVar(varName, `${prevVal}${rhs}`)
              }
            } else {
              addVar(varName, rhs)
            }
            return true
          }
        }
        return false
      }
      if (!seenCommand) {
        if (handleSpecialAssign(expandedTok)) continue
        const assignMatch = SHELL_ASSIGN_RE.exec(expandedTok.dequoted)
        if (assignMatch) {
          const assignCands = [expandedTok.dequoted, ...(expandedTok.braceBranches ?? [])]
          const prefixOnly = !seenAssignPrefix && segHasTrailingCommand(idx)
          for (const cand of assignCands) {
            const am = SHELL_ASSIGN_RE.exec(cand)
            if (!am) continue
            const [, varName, rhs] = am
            if (isDangerousEnvVar(varName)) {
              flagUnresolvable(`Dangerous shell environment assignment "${varName}" is blocked near protected scope.`)
            }
            if ((isUncertainAssignSeg || prefixOnly || uncertainAssignPrefix) && !vars.has(varName)) {
              addVar(varName, '')
            }
            addVar(varName, rhs)
          }
          continue
        }
        if (seenAssignPrefix && (expandedTok.dequoted.startsWith('-') || expandedTok.dequoted.startsWith('+')) && expandedTok.dequoted !== '--') {
          if (/^-[A-Za-z]*r[A-Za-z]*$/.test(expandedTok.dequoted)) isReadonlyDecl = true
          if (!/^-[xrg]+$/.test(expandedTok.dequoted)) uncertainAssignPrefix = true
        } else if (seenAssignPrefix && (assignPrefixName === 'readonly' || isReadonlyDecl) && SHELL_VAR_NAME_RE.test(expandedTok.dequoted)) {
          if (!vars.has(expandedTok.dequoted)) {
            addVar(expandedTok.dequoted, '')
          }
          continue
        }
        seenCommand = true
      } else if (seenAssignPrefix) {
        if (handleSpecialAssign(expandedTok)) continue
        if ((expandedTok.dequoted.startsWith('-') || expandedTok.dequoted.startsWith('+')) && expandedTok.dequoted !== '--' && !SHELL_ASSIGN_RE.test(expandedTok.dequoted)) {
          if (/^-[A-Za-z]*r[A-Za-z]*$/.test(expandedTok.dequoted)) isReadonlyDecl = true
          if (!/^-[xrg]+$/.test(expandedTok.dequoted)) uncertainAssignPrefix = true
          continue
        }
        const am = SHELL_ASSIGN_RE.exec(expandedTok.dequoted)
        if (am) {
          if (isDangerousEnvVar(am[1])) {
            flagUnresolvable(`Dangerous shell environment assignment "${am[1]}" is blocked near protected scope.`)
          }
          if ((isUncertainAssignSeg || uncertainAssignPrefix) && !vars.has(am[1])) {
            addVar(am[1], '')
          }
          addVar(am[1], am[2])
        } else if ((assignPrefixName === 'readonly' || isReadonlyDecl) && SHELL_VAR_NAME_RE.test(expandedTok.dequoted)) {
          if (!vars.has(expandedTok.dequoted)) {
            addVar(expandedTok.dequoted, '')
          }
        }
      }
    }

    // Track structural control-flow depth (`if`/`while`/`until`/`for`/`select`/`case`/`{`/`function` -> `fi`/`done`/`esac`/`}`)
    if (dialect === 'posix') {
      let cIdx = 0
      while (cIdx < outTokens.length) {
        const kwTok = outTokens[cIdx]
        if (kwTok.hasQuotesOrEscapes || kwTok.hasNonSystemDollar || (kwTok.braceBranches?.length ?? 1) > 1) break
        const kw = kwTok.dequoted
        if (kw === 'if' || kw === 'while' || kw === 'until' || kw === 'for' || kw === 'select') {
          controlDepth += 1
          cIdx += 1
          continue
        }
        if (kw === 'case') {
          caseDepth += 1
          controlDepth += 1
          cIdx += 1
          continue
        }
        if (kw === '{') {
          braceGroupDepth += 1
          controlDepth += 1
          cIdx += 1
          continue
        }
        if (kw === 'function') {
          controlDepth += 1
          cIdx += 1
          if (cIdx < outTokens.length && outTokens[cIdx].dequoted !== '{') cIdx += 1
          continue
        }
        if (kw === 'then' || kw === 'elif' || kw === 'else' || kw === 'do' || kw === '!') {
          cIdx += 1
          continue
        }
        if (kw === 'fi' || kw === 'done') {
          if (controlDepth > 0) controlDepth -= 1
          cIdx += 1
          continue
        }
        if (kw === 'esac') {
          if (caseDepth > 0) caseDepth -= 1
          if (controlDepth > 0) controlDepth -= 1
          cIdx += 1
          continue
        }
        if (kw === '}') {
          if (braceGroupDepth > 0) braceGroupDepth -= 1
          if (controlDepth > 0) controlDepth -= 1
          cIdx += 1
          continue
        }
        break
      }
      if (seg.definesFunction && outTokens.some(t => t.dequoted === '{')) {
        // `cd() { ...` opened a `{` brace group after the function name token
        const openBracePos = outTokens.findIndex(t => t.dequoted === '{')
        if (openBracePos > 0) {
          braceGroupDepth += 1
          controlDepth += 1
        }
      }
    }

    // Handle `for VAR in word1 word2 ...` / `select VAR in word1 word2 ...` loop variable accumulation
    let forOffset = 0
    while (
      forOffset < outTokens.length
      && outTokens[forOffset].dequoted.toLowerCase() !== 'select'
      && SHELL_COMPOUND_PREFIXES.has(outTokens[forOffset].dequoted.toLowerCase())
    ) {
      forOffset += 1
    }
    if (
      dialect === 'posix'
      && outTokens.length >= forOffset + 4
      && (outTokens[forOffset].dequoted === 'for' || outTokens[forOffset].dequoted === 'select')
      && SHELL_VAR_NAME_RE.test(outTokens[forOffset + 1].dequoted)
      && outTokens[forOffset + 2].dequoted === 'in'
    ) {
      const loopVar = outTokens[forOffset + 1].dequoted
      for (const wordTok of outTokens.slice(forOffset + 3)) {
        const vals = new Set([wordTok.dequoted, ...(wordTok.braceBranches ?? [])])
        if (wordTok.hasUnquotedDollar && Array.isArray(wordTok.ifsWords)) {
          for (const iw of wordTok.ifsWords) vals.add(iw)
        }
        for (const val of vals) {
          addVar(loopVar, val)
        }
      }
    }

    const outRedirects = seg.redirects.map(r => expandToken(r, { updateVars: true }))
    const outSeg = {
      tokens: outTokens,
      redirects: outRedirects,
      precededByPipe: seg.precededByPipe,
      followedByPipe: seg.followedByPipe,
      precededByCondOp: seg.precededByCondOp,
      followedByBackground: seg.followedByBackground,
      hasStdinRedirect: seg.hasStdinRedirect,
      subshellEnterCount: seg.subshellEnterCount,
      subshellExitCount: seg.subshellExitCount,
      subshellDepth: seg.subshellDepth,
      controlDepth,
      caseDepth,
      braceGroupDepth,
      definesFunction: definesFunc,
      upstreamPipeSegments: seg.precededByPipe ? [...pipelineSegments] : [],
    }
    if (strictShell) {
      const gateErr = checkStrictCommandGate(outSeg, dialect)
      if (gateErr) flagUnresolvable(gateErr)
    }
    expandedSegments.push(outSeg)
    if (seg.followedByPipe) {
      pipelineSegments.push(outSeg)
    } else {
      pipelineSegments = []
    }
  }
  expandedSegments.unresolvableReason = unresolvableReason
  expandedSegments.vars = vars
  expandedSegments.nesting = {
    subshellDepth,
    controlDepth,
    caseDepth,
    braceGroupDepth,
  }
  return expandedSegments
}

export function isCdCommandName(cmd, dialect = 'posix') {
  if (!cmd) return false
  const low = cmd.toLowerCase()
  if (low === 'cd' || low === 'pushd' || low === 'popd' || low === 'chdir') return true
  if (dialect === 'pwsh') {
    return low === 'set-location' || low === 'sl' || low === 'push-location' || low === 'pop-location'
  }
  return false
}

export function extractCdActionFromSegment(segOrTokens, dialect = 'posix') {
  const seg = Array.isArray(segOrTokens) ? { tokens: segOrTokens } : segOrTokens
  const tokens = seg?.tokens
  if (seg?.definesFunction || !Array.isArray(tokens) || tokens.length === 0) return undefined
  const { cmdIndex: i, usedSubprocessWrapper, commandQueryFlag } = skipCommandPrefixes(tokens, dialect, { strictShell: false })
  if (i >= tokens.length || commandQueryFlag) return undefined
  const cmdCandidates = [tokens[i].dequoted, ...(tokens[i].braceBranches ?? [])].filter(Boolean)
  const matchedCmd = cmdCandidates.find(cmd => isCdCommandName(cmd, dialect))
  if (!matchedCmd) return undefined
  const baseCmd = matchedCmd.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  const kind = (baseCmd === 'pushd' || baseCmd === 'push-location')
    ? 'pushd'
    : ((baseCmd === 'popd' || baseCmd === 'pop-location') ? 'popd' : 'cd')

  let targetTok = null
  let isDash = false
  let isStackOp = false
  let noCdFlag = false
  let hasInvalidFlag = false
  let hasExtraArgs = false
  let endOfFlags = false

  for (let j = i + 1; j < tokens.length; j += 1) {
    const tok = tokens[j]
    const arg = tok.dequoted
    if (arg === undefined || arg === null) continue
    if (arg === '') {
      if (kind === 'popd' || targetTok || isStackOp) {
        hasExtraArgs = true
      } else {
        targetTok = tok
        if (!(dialect === 'posix' && kind === 'cd' && tok.hasUnquotedDollar)) {
          hasInvalidFlag = true
        }
      }
      continue
    }
    if (!endOfFlags && arg === '--') {
      endOfFlags = true
      continue
    }
    if (arg === '-') {
      if (targetTok || kind === 'popd') {
        hasExtraArgs = true
      } else {
        isDash = true
        targetTok = tok
      }
      continue
    }
    if (!endOfFlags && (kind === 'pushd' || kind === 'popd') && /^[+-]\d+$/.test(arg)) {
      isStackOp = true
      continue
    }
    if (!endOfFlags && arg.startsWith('-')) {
      if (kind === 'pushd' || kind === 'popd') {
        if (arg === '-n') noCdFlag = true
        else hasInvalidFlag = true
      } else if (!/^-[LP]+$/.test(arg)) {
        hasInvalidFlag = true
      }
      continue
    }
    if (kind === 'popd' || targetTok || isStackOp) {
      hasExtraArgs = true
      continue
    }
    targetTok = tok
  }

  const isSwap = kind === 'pushd' && !targetTok && !isStackOp && !hasExtraArgs
  if (kind === 'cd' && !targetTok) {
    targetTok = {
      dequoted: '~',
      rawPreserved: '~',
      hasUnquotedTildePrefix: true,
      unquotedTildeBranches: new Set(['~']),
    }
  }
  const branches = targetTok
    ? [...new Set([
      ...(Array.isArray(targetTok.braceBranches) && targetTok.braceBranches.length > 0
        ? targetTok.braceBranches
        : [targetTok.dequoted]),
      targetTok.dequoted,
    ].filter(Boolean))]
    : []

  return {
    kind,
    targetTok,
    isDash,
    isStackOp,
    isSwap,
    noCdFlag,
    hasInvalidFlag,
    hasExtraArgs,
    isBuiltinOrBare: !usedSubprocessWrapper,
    branches,
  }
}

export function extractCdTargetFromSegment(tokens, dialect = 'posix') {
  const action = extractCdActionFromSegment(tokens, dialect)
  if (!action || action.kind === 'popd') return undefined
  return action.targetTok ?? undefined
}

function unexpandedBracesToRegex(seg) {
  if (typeof seg !== 'string' || !seg.includes('{') || !seg.includes('}')) return null
  let out = '^'
  for (let i = 0; i < seg.length; i += 1) {
    const ch = seg[i]
    if (ch === '{') {
      const close = findMatchingParamBrace(seg, i)
      if (close > i + 1) {
        const inner = seg.slice(i + 1, close)
        if (!inner.includes('{')) {
          if (inner.includes(',')) {
            const alts = inner.split(',').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            out += `(?:${alts.join('|')})`
            i = close
            continue
          }
          const seq = parseSequenceBody(inner, 64)
          if (seq && seq.values.length > 0) {
            const alts = seq.values.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            out += `(?:${alts.join('|')})`
            i = close
            continue
          }
        }
      }
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  out += '$'
  try {
    return new RegExp(out, process.platform === 'linux' ? '' : 'i')
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err
    return null
  }
}

function normalizeSlashAndDrive(token) {
  const raw = String(token ?? '').trim().replace(/^file:\/\//i, '')
  if (!raw) return []
  const out = new Set([raw])
  const fwd = raw.replace(/\\/g, '/')
  out.add(fwd)
  const drive = DRIVE_PATH_RE.exec(fwd)
  if (drive) {
    out.add(`/${drive[1].toLowerCase()}/${drive[2]}`)
  } else {
    const msys = MSYS_DRIVE_RE.exec(fwd)
    if (msys) out.add(`${msys[1].toUpperCase()}:/${msys[2]}`)
  }
  return [...out]
}

function sessionRefOf(execOrAgent) {
  const agent = execOrAgent?.agent ?? execOrAgent
  return agent?.id ?? agent?.session?.id
}

function safeResolvePreset(presets, name, warn) {
  if (!name || typeof presets?.resolve !== 'function') return undefined
  try {
    return presets.resolve(name)
  } catch (err) {
    warn?.(`omnimux-bots: could not resolve permission preset "${name}"`, err)
    return undefined
  }
}

async function safeRealpath(targetPath, warn) {
  try {
    return await realpath(targetPath)
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' && err?.code !== 'ELOOP') {
      warn?.('omnimux-bots: realpath failed in privacy guard', err)
    }
    return undefined
  }
}

async function safeStatDir(targetPath, warn) {
  try {
    const st = await stat(targetPath)
    return st.isDirectory()
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' && err?.code !== 'ELOOP') {
      warn?.('omnimux-bots: stat failed in privacy guard', err)
    }
    return false
  }
}

export async function safeAccessibleDir(targetPath, warn) {
  try {
    const st = await stat(targetPath)
    if (!st.isDirectory()) return false
    await access(targetPath, constants.X_OK)
    return true
  } catch (err) {
    if (
      err?.code !== 'ENOENT'
      && err?.code !== 'ENOTDIR'
      && err?.code !== 'ELOOP'
      && err?.code !== 'EACCES'
      && err?.code !== 'EPERM'
    ) {
      warn?.('omnimux-bots: stat/access failed in privacy guard', err)
    }
    return false
  }
}

async function resolveKernelOrder(rawExpanded, base, warn) {
  const drive = DRIVE_PATH_RE.exec(rawExpanded)
  let cur
  let segs
  if (isAbsolute(rawExpanded) || drive) {
    const norm = rawExpanded.replace(/\\/g, '/')
    if (drive) {
      cur = `${drive[1]}:/`
      segs = drive[2].split('/').filter(Boolean)
    } else {
      cur = '/'
      segs = norm.split('/').filter(Boolean)
    }
  } else {
    cur = await realBeyond(base ?? '.')
    segs = rawExpanded.split(/[\\/]+/).filter(Boolean)
  }
  for (const seg of segs) {
    if (seg === '.' || seg === '') continue
    if (seg === '..') {
      const realCur = (await safeRealpath(cur, warn)) ?? (await realBeyond(cur))
      cur = dirname(realCur)
    } else {
      cur = join(cur, seg)
    }
  }
  return realBeyond(cur)
}

export function createPrivacyService(ctx, {
  getState,
  updateState,
  ownerOf,
  isMain,
  getTeamDir,
  getDataRoots,
  resolveWorkspacePath,
  getCoordDb,
  getWorkForSession,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  let crossBoundaryGuard = null
  let closed = false
  const approvedOutboundExecs = new WeakSet()
  const scopedPolicySnapshots = new Map()

  const approvalSvc = () => ctx.get?.('approval')
  const presetsSvc = () => ctx.get?.('permissionPresets')
  const sandboxSvc = () => ctx.get?.('sandboxPolicy')
  const dshHomeSvc = () => ctx.get?.('dshHome')

  function rootsList() {
    const provided = typeof getDataRoots === 'function' ? getDataRoots() : undefined
    if (Array.isArray(provided) && provided.length > 0) return provided.filter(Boolean)
    return [dshHomeSvc() ?? dshHomeOf(process.env.DSH_HOME)]
  }

  function isPrivate(botId) {
    if (!botId) return false
    return getState?.()?.bots?.[botId]?.private === true
  }

  function protectedBots() {
    const state = getState?.() ?? {}
    const active = Object.values(state.bots ?? {}).filter(b => b?.private === true)
    const archived = Array.isArray(state.privateArchives) ? state.privateArchives.filter(Boolean) : []
    return [...active, ...archived]
  }

  function hasOtherProtectedBots(self) {
    return protectedBots().some(entry => entry && (!self || entry.id !== self))
  }

  function sharedProtectedSpecs(self) {
    const allProtected = protectedBots()
    if (allProtected.length === 0) return undefined
    const otherProtected = allProtected.filter(entry => !self || entry.id !== self)
    if (otherProtected.length === 0 && !isPrivate(self)) return undefined
    const state = getState?.() ?? {}
    const archiveActive = (Array.isArray(state.privateArchives) && state.privateArchives.length > 0)
      || allProtected.some(entry => entry?.archiving === true)
    const owner = otherProtected[0] ?? { id: '__host__', name: 'Host Persistence' }
    const sqlitePrefixes = []
    const exactOrDirPaths = []
    const dshRoots = []
    for (const root of rootsList()) {
      const botsHome = join(root, 'omnimux', 'bots')
      dshRoots.push(root)
      sqlitePrefixes.push(
        join(botsHome, 'coordination.sqlite'),
        join(botsHome, 'chat-index.sqlite'),
        join(botsHome, 'usage.sqlite'),
      )
      exactOrDirPaths.push(
        join(botsHome, 'host.lock'),
        join(botsHome, 'task-reports'),
        join(botsHome, 'handoff-results'),
        join(botsHome, 'memory', 'journal.jsonl'),
        join(botsHome, 'memory', 'pending.json'),
        join(botsHome, 'memory', 'summaries'),
        join(botsHome, 'memory', 'snapshots'),
        join(root, 'mcp.json'),
        join(root, 'telemetry.json'),
        join(root, 'sessions'),
        join(root, 'workspaces'),
        join(root, 'storage'),
      )
      if (archiveActive || otherProtected.length > 0) {
        exactOrDirPaths.push(join(botsHome, 'memory', 'archive'))
      }
    }
    return { owner, sqlitePrefixes, exactOrDirPaths, dshRoots }
  }

  function regionsOf(entry) {
    if (!entry?.id) return []
    const dirs = [entry.workDir, entry.archivePath, ...(entry.extraDirs ?? [])].filter(
      v => typeof v === 'string' && v.trim() !== '',
    )
    const folderId = sanitizeFolderId(entry.id)
    for (const root of rootsList()) {
      const botsHome = join(root, 'omnimux', 'bots')
      dirs.push(
        join(botsHome, 'memory', 'bots', folderId),
        join(root, 'browser-profiles', entry.id),
        join(root, 'browser-downloads', entry.id),
        join(root, 'side', `${entry.id}.json`),
        join(root, 'btw', entry.id),
      )
    }
    return [...new Set(dirs)]
  }

  function sessionsOf(entry) {
    if (!entry?.id) return []
    const ids = new Set([entry.id])
    if (Array.isArray(entry.sessionIds)) {
      for (const sid of entry.sessionIds) {
        if (typeof sid === 'string' && sid) ids.add(sid)
      }
    }
    if (entry.sessionId) {
      for (const sid of ownChatSessions(entry)) ids.add(sid)
      for (const sid of retiredTaskSessionIds(entry)) ids.add(sid)
      const state = getState?.() ?? {}
      for (const room of Object.values(state.rooms ?? {})) {
        if (room?.sessions?.[entry.id]) ids.add(room.sessions[entry.id])
        for (const seg of room?.segments?.[entry.id] ?? []) {
          if (seg?.sessionId) ids.add(seg.sessionId)
        }
      }
      const coordDb = getCoordDb?.()
      if (coordDb && !coordDb.isClosed?.()) {
        for (const work of coordDb.listWorks?.({ botId: entry.id, limit: 1000 }) ?? []) {
          if (work?.sessionId) ids.add(work.sessionId)
        }
      }
    }
    return [...ids]
  }

  async function canonicalVariants(rawPath, { base, memo } = {}) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') return []
    const trimmed = rawPath.trim()
    const forms = trimmed.includes('\\')
      ? [...new Set([trimmed, trimmed.replace(/\\/g, '/')])]
      : [trimmed]
    const out = new Set()
    for (const form of forms) {
      const expanded = expandHome(form)
      const hasDotDot = expanded === '..' || /(?:^|[\\/])\.\.(?:$|[\\/])/.test(expanded)
      const resolved = base ? resolve(base, expanded) : resolve(expanded)
      const key = hasDotDot
        ? `kernel:${foldPath(base ?? '')}:${foldPath(expanded)}`
        : foldPath(resolved)
      let variants
      if (memo?.has(key)) {
        variants = await memo.get(key)
      } else {
        const compute = (async () => {
          const canonical = await realBeyond(resolved)
          const list = [resolved, canonical]
          if (hasDotDot) {
            list.push(await resolveKernelOrder(expanded, base, warn))
          }
          return [...new Set(list)]
        })()
        if (memo) {
          memo.set(key, compute)
          compute.then(undefined, () => {
            memo.delete(key)
          })
        }
        variants = await compute
      }
      for (const v of variants) out.add(v)
    }
    return [...out]
  }

  async function ownerOfPath(targetPath, { self, search = false, base, memo } = {}) {
    const candidates = await canonicalVariants(targetPath, { base, memo })
    if (candidates.length === 0) return undefined

    for (const entry of protectedBots()) {
      if (!entry || (self && entry.id === self)) continue
      for (const region of regionsOf(entry)) {
        const regionVariants = await canonicalVariants(region, { memo })
        for (const candidate of candidates) {
          for (const rv of regionVariants) {
            if (within(candidate, rv) || (search && within(rv, candidate))) {
              return { owner: entry, kind: 'region', matched: region }
            }
          }
        }
      }
      for (const sid of sessionsOf(entry)) {
        if (!sid || sid === entry.id) continue
        const needle = foldPath(sid)
        for (const candidate of candidates) {
          const folded = foldPath(candidate)
          if (folded.includes(needle)) {
            return { owner: entry, kind: 'session', matched: sid }
          }
        }
      }
    }

    const shared = sharedProtectedSpecs(self)
    if (shared) {
      for (const dbPrefix of shared.sqlitePrefixes) {
        const dbVariants = await canonicalVariants(dbPrefix, { memo })
        const foldedPrefixes = dbVariants.map(foldPath)
        for (const candidate of candidates) {
          const fc = foldPath(candidate)
          for (let idx = 0; idx < dbVariants.length; idx += 1) {
            const dv = dbVariants[idx]
            if (fc.startsWith(foldedPrefixes[idx]) || within(candidate, dv) || (search && within(dv, candidate))) {
              return { owner: shared.owner, kind: 'shared', matched: dbPrefix }
            }
          }
        }
      }
      for (const item of shared.exactOrDirPaths) {
        const itemVariants = await canonicalVariants(item, { memo })
        for (const candidate of candidates) {
          for (const iv of itemVariants) {
            if (within(candidate, iv) || (search && within(iv, candidate))) {
              return { owner: shared.owner, kind: 'shared', matched: item }
            }
          }
        }
      }
      for (const root of shared.dshRoots) {
        const rootVariants = await canonicalVariants(root, { memo })
        for (const candidate of candidates) {
          for (const rv of rootVariants) {
            if (within(candidate, rv)) {
              const rel = foldPath(relative(rv, candidate)).replace(/\\/g, '/')
              if (rel.startsWith('api-')) {
                return { owner: shared.owner, kind: 'shared', matched: join(root, 'api-*') }
              }
            }
          }
        }
      }
    }
    return undefined
  }

  async function symlinkMapInBase(dir, memo) {
    if (!dir) return new Map()
    const key = `symlinks:${foldPath(dir)}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      const names = new Map()
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          if (entry.isSymbolicLink()) names.set(foldPath(entry.name), entry.name)
        }
      } catch (err) {
        if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
          warn?.('omnimux-bots: readdir failed in symlink check', err)
        }
      }
      return names
    })()
    if (memo) {
      memo.set(key, promise)
      promise.catch(() => memo.delete(key))
    }
    return promise
  }

  async function symlinksInBase(dir, memo) {
    const map = await symlinkMapInBase(dir, memo)
    return new Set(map.keys())
  }

  async function symlinkNamesInBase(dir, memo) {
    const map = await symlinkMapInBase(dir, memo)
    return [...map.values()]
  }

  async function collectNestedSymlinks(rootDir, { maxDepth = 16, maxDirs = 4096, memo } = {}) {
    if (!rootDir) return []
    const key = `nestedSymlinks:${foldPath(rootDir)}:${maxDepth}:${maxDirs}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      const symlinks = []
      const rootReal = await realBeyond(rootDir)
      const queue = [{ dir: rootDir, depth: 0 }]
      const visitedRealDirs = new Set([foldPath(rootReal)])
      let dirsVisited = 0
      while (queue.length > 0 && dirsVisited < maxDirs) {
        const { dir, depth } = queue.shift()
        dirsVisited += 1
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch (err) {
          if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
            warn?.('omnimux-bots: readdir failed in nested symlink check', err)
          }
          continue
        }
        for (const entry of entries) {
          const fullPath = join(dir, entry.name)
          if (entry.isSymbolicLink()) {
            symlinks.push({
              name: entry.name,
              foldedName: foldPath(entry.name),
              fullPath,
              relPath: relative(rootDir, fullPath).replace(/\\/g, '/'),
            })
            if (depth + 1 < maxDepth && await safeStatDir(fullPath, warn)) {
              const canonDir = await realBeyond(fullPath)
              const foldedCanon = foldPath(canonDir)
              if (!visitedRealDirs.has(foldedCanon)) {
                visitedRealDirs.add(foldedCanon)
                queue.push({ dir: fullPath, depth: depth + 1 })
              }
            }
          } else if (entry.isDirectory() && depth + 1 < maxDepth) {
            const canonDir = await realBeyond(fullPath)
            const foldedCanon = foldPath(canonDir)
            if (!visitedRealDirs.has(foldedCanon)) {
              visitedRealDirs.add(foldedCanon)
              queue.push({ dir: fullPath, depth: depth + 1 })
            }
          }
        }
      }
      return symlinks
    })()
    if (memo) {
      memo.set(key, promise)
      promise.then(undefined, () => {
        memo.delete(key)
      })
    }
    return promise
  }

  async function ownerInText(text, {
    self,
    base,
    extraBases,
    prevBases: initialPrevBases,
    memo,
    dialect = 'posix',
    depth = 0,
    strictShell = false,
    checkGlobPattern,
    initialVars,
    initialNesting,
    initialDirStack,
  } = {}) {
    if (typeof text !== 'string' || text.trim() === '' || depth > 4) return undefined
    const list = protectedBots()
    if (list.length === 0) return undefined

    const foldedText = foldPath(text)
    for (const entry of list) {
      if (!entry || (self && entry.id === self)) continue
      for (const sid of sessionsOf(entry)) {
        if (!sid || sid === entry.id) continue
        if (foldedText.includes(foldPath(sid))) {
          return { owner: entry, kind: 'session', matched: sid }
        }
      }
    }

    const strict = Boolean(strictShell) && hasOtherProtectedBots(self)
    if (strict) {
      assertSafeShellInputText(text, { interactivePty: false })
    }
    const roots = rootsList()
    const homeVal = homedir()
    const dshVal = roots[0] ?? dshHomeOf(process.env.DSH_HOME)
    const segments = parseShellSegments(text, {
      dialect,
      env: {
        HOME: homeVal,
        DSH_HOME: dshVal,
        PWD: base ?? '',
        ...(Array.isArray(initialPrevBases) && initialPrevBases[0] ? { OLDPWD: initialPrevBases[0] } : {}),
        TMPDIR: tmpdir(),
      },
      strictShell: strict,
      initialVars,
      initialNesting,
    })
    if (strict && segments.unresolvableReason) {
      throw new BotError('forbidden', segments.unresolvableReason)
    }

    const protectedEntries = list.filter(entry => entry && (!self || entry.id !== self))
    const driveRegions = protectedEntries.flatMap(entry =>
      regionsOf(entry).flatMap(r => normalizeSlashAndDrive(r).map(v => ({ entry, region: r, norm: foldPath(v) }))),
    )

    const matchProtectedCandidate = async (variant, checkBase, symSet, baseHasProtectedChild, forceCheck = false) => {
      const lower = variant.toLowerCase()
      const firstSeg = foldPath(variant.split(/[\\/]/)[0] ?? '')
      const looksLikePath = forceCheck
        || variant.includes('/') || variant.includes('\\')
        || variant.startsWith('~') || variant.startsWith('.')
        || DRIVE_PATH_RE.test(variant)
        || PROTECTED_BASENAMES.has(lower)
        || symSet.has(foldPath(variant))
        || (firstSeg !== '' && symSet.has(firstSeg))
      if (!looksLikePath && !baseHasProtectedChild) return undefined

      for (const dr of driveRegions) {
        const fn = foldPath(variant)
        if (fn === dr.norm || fn.startsWith(`${dr.norm.replace(/\/+$/, '')}/`)) {
          return { owner: dr.entry, kind: 'region', matched: dr.region }
        }
      }
      return ownerOfPath(variant, { self, search: true, base: checkBase, memo })
    }

    const baseInfoCache = new Map()
    const getBaseInfo = async (checkBase) => {
      const key = checkBase ? foldPath(checkBase) : '__none__'
      if (baseInfoCache.has(key)) return baseInfoCache.get(key)
      const baseResolved = checkBase ? await realBeyond(checkBase) : undefined
      const symMap = checkBase ? await symlinkMapInBase(checkBase, memo) : new Map()
      const symSet = new Set(symMap.keys())
      const symNames = [...symMap.values()]
      const protectedFirstSegs = new Set()
      let baseHasProtectedChild = false
      if (baseResolved) {
        for (const entry of protectedEntries) {
          for (const r of regionsOf(entry)) {
            const rCanon = await realBeyond(r)
            for (const reg of rCanon && rCanon !== r ? [r, rCanon] : [r]) {
              if (within(reg, baseResolved)) {
                baseHasProtectedChild = true
                const relSeg = relative(baseResolved, reg).split(/[\\/]+/).filter(Boolean)[0]
                if (relSeg) protectedFirstSegs.add(foldPath(relSeg))
              }
            }
          }
        }
      }
      const info = { symSet, symNames, baseHasProtectedChild, protectedFirstSegs }
      baseInfoCache.set(key, info)
      return info
    }

    const dedupeBases = (listItems, { strictCap = false } = {}) => {
      const seen = new Set()
      const out = []
      for (const item of listItems) {
        if (!item) continue
        const key = foldPath(item)
        if (!seen.has(key)) {
          if (out.length >= MAX_CANDIDATE_BASES) {
            if (strict && strictCap) {
              throw new BotError('forbidden', 'Too many directory changes near protected scope.')
            }
            break
          }
          seen.add(key)
          out.push(item)
        }
      }
      return out
    }

    let curBases = dedupeBases([...(Array.isArray(extraBases) ? extraBases : []), base])
    let prevBases = Array.isArray(initialPrevBases) && initialPrevBases.length > 0
      ? dedupeBases(initialPrevBases)
      : []
    let oldPwdMayBeUnset = !Array.isArray(initialPrevBases) || initialPrevBases.length === 0
    let pwdTracked = curBases.length > 1
    let hasCustomDynVars = initialVars instanceof Map && initialVars.size > 0
    let dirStack = Array.isArray(initialDirStack) ? initialDirStack.map(entry => [...entry]) : []
    let dynVars = new Map()
    if (initialVars instanceof Map) {
      for (const [k, v] of initialVars.entries()) {
        if (SHELL_VAR_NAME_RE.test(k) && v instanceof Set) {
          dynVars.set(k, new Set(v))
        }
      }
    }
    const cloneDynVarsMap = (src) => {
      const copy = new Map()
      for (const [k, v] of src.entries()) {
        copy.set(k, new Set(v))
      }
      return copy
    }
    const addDynVar = (name, val) => {
      if (!SHELL_VAR_NAME_RE.test(name) || val === undefined || val === null) return
      let set = dynVars.get(name)
      if (!set) {
        if (dynVars.size >= 64) return
        set = new Set()
        dynVars.set(name, set)
      }
      if (set.size < 16) set.add(String(val).slice(0, 4096))
      hasCustomDynVars = true
    }
    const syncDynPwd = () => {
      if (curBases.length > 0) dynVars.set('PWD', new Set(curBases.slice(0, 16)))
      if (prevBases.length > 0) {
        const oldVals = prevBases.slice(0, 16)
        if (oldPwdMayBeUnset && !oldVals.includes('')) oldVals.push('')
        dynVars.set('OLDPWD', new Set(oldVals))
      }
    }
    const frameStack = []
    const pushFrame = () => {
      frameStack.push({
        curBases: [...curBases],
        prevBases: [...prevBases],
        oldPwdMayBeUnset,
        pwdTracked,
        dirStack: dirStack.map(entry => [...entry]),
        dynVars: cloneDynVarsMap(dynVars),
      })
    }
    const popFrame = () => {
      const restored = frameStack.pop()
      if (!restored) return
      curBases = restored.curBases
      prevBases = restored.prevBases
      oldPwdMayBeUnset = restored.oldPwdMayBeUnset
      pwdTracked = restored.pwdTracked
      dirStack = restored.dirStack
      dynVars = restored.dynVars
    }

    if (!strict) {
      const hasCmdSubst = (dialect === 'posix' || dialect === 'pwsh') && (text.includes('$(') || text.includes('`'))
      if (hasCmdSubst) {
        for (const subScript of extractCommandSubstitutionScripts(text)) {
          const hit = await ownerInText(subScript, { self, base, memo, dialect, depth: depth + 1 })
          if (hit) return hit
        }
      }
    }

    for (const seg of segments) {
      const enterCount = Number(seg.subshellEnterCount ?? 0) || 0
      for (let eIdx = 0; eIdx < enterCount; eIdx += 1) {
        pushFrame()
      }
      const mergedBases = dedupeBases([...curBases, ...(Array.isArray(extraBases) ? extraBases : []), base])
      const checkBases = mergedBases.length > 0 ? mergedBases : [undefined]

      if (!strict) {
        for (const subScript of extractSubshellScriptsFromSegment(seg, dialect)) {
          for (const checkBase of checkBases) {
            const hit = await ownerInText(subScript, { self, base: checkBase, memo, dialect, depth: depth + 1 })
            if (hit) return hit
          }
        }
      }

      const expandDynamicToken = (tok) => {
        if ((!pwdTracked && !hasCustomDynVars) || !tok?.rawDequoted || !(tok.expandableDollars?.size > 0)) {
          return {
            forms: [],
            ifsWords: [],
            ifsWordLists: [],
            hasIfsMultiWord: false,
            unquotedTildeForms: new Set(),
            unquotedAssignParts: new Set(),
          }
        }
        const forms = new Set()
        const ifsSet = new Set()
        const ifsWordLists = []
        let hasIfsMultiWord = false
        const unquotedTildeForms = new Set()
        const unquotedAssignParts = new Set()
        const cands = [
          tok.rawDequoted,
          ...(tok.rawBraceBranches ?? []),
          ...(tok.braceBranches ?? []),
        ].filter(Boolean)
        for (const b of new Set(cands)) {
          if (!b || !b.includes('$')) continue
          const bAllowTilde = isFormUnquotedTilde(tok, b)
          const res = expandParamString(b, { vars: dynVars, addVar: addDynVar, dialect, updateVars: false })
          for (const v of res.variants) {
            forms.add(v)
            if (bAllowTilde && typeof v === 'string' && v.startsWith('~')) {
              unquotedTildeForms.add(v)
            }
          }
          const bAssign = SHELL_ASSIGN_RE.exec(b)
          if (bAssign) {
            for (const part of bAssign[2].split(':')) {
              if (!part || !part.includes('$')) continue
              if (isAssignPartUnquotedTilde(tok, part)) {
                const pRes = expandParamString(part, { vars: dynVars, addVar: addDynVar, dialect, updateVars: false })
                for (const pv of pRes.variants) {
                  if (typeof pv === 'string' && pv.startsWith('~')) {
                    unquotedAssignParts.add(pv)
                  }
                }
              }
            }
          }
        }
        if (dialect === 'posix' && tok.hasUnquotedDollar && Array.isArray(tok.cells)) {
          const cellRes = (tok.unquotedBraces?.size > 0)
            ? expandCellBraces(tok.cells, { maxBranches: 64, maxSpans: 64, maxDepth: 6, requireComma: true, allowSequence: true })
            : { branches: [tok.cells] }
          let dynIfsTruncated = false
          for (const cb of cellRes.branches) {
            const ifsRes = splitPosixCellsWithIfs(cb, { vars: dynVars, addVar: addDynVar, dialect, maxWords: 8192 })
            if (ifsRes.hasIfsMultiWord) hasIfsMultiWord = true
            if (ifsRes.truncated) dynIfsTruncated = true
            for (const wl of ifsRes.wordLists) {
              if (ifsWordLists.length < 64) ifsWordLists.push(wl)
              else dynIfsTruncated = true
            }
            for (const w of ifsRes.words) {
              if (ifsSet.has(w)) continue
              if (ifsSet.size < 8192) ifsSet.add(w)
              else dynIfsTruncated = true
            }
          }
          if (strict && dynIfsTruncated) {
            throw new BotError('forbidden', 'Shell $IFS word-splitting limit exceeded near protected scope.')
          }
        }
        return {
          forms: [...forms],
          ifsWords: [...ifsSet],
          ifsWordLists,
          hasIfsMultiWord,
          unquotedTildeForms,
          unquotedAssignParts,
        }
      }

      applySegmentAssignmentsToVars(seg, {
        vars: dynVars,
        addVar: addDynVar,
        dialect,
        home: homeVal,
        curDirs: curBases,
        prevDirs: prevBases,
        dirStack,
      })

      const cdAction = extractCdActionFromSegment(seg, dialect)
      if (cdAction) {
        const dynCdRes = cdAction.targetTok
          ? expandDynamicToken(cdAction.targetTok)
          : {
            forms: [],
            ifsWords: [],
            ifsWordLists: [],
            hasIfsMultiWord: false,
            unquotedTildeForms: new Set(),
            unquotedAssignParts: new Set(),
          }
        const tokIfsWords = dialect === 'posix' && cdAction.targetTok?.hasUnquotedDollar
          ? (cdAction.targetTok.ifsWords ?? [])
          : []
        const cdBranches = cdAction.targetTok
          ? [...new Set([...cdAction.branches, ...dynCdRes.forms, ...tokIfsWords, ...dynCdRes.ifsWords])]
          : []
        const isUnquotedHomeFallbackBranch = (branch) => (
          dialect === 'posix'
          && cdAction.kind === 'cd'
          && (branch === '' || /^\s+$/.test(branch))
          && (cdAction.targetTok?.hasUnquotedDollar || !cdAction.targetTok?.hasQuotesOrEscapes)
        )
        const cdBranchCandidates = cdAction.targetTok
          ? [...new Set([...cdBranches, ...(cdAction.targetTok.braceBranches ?? [])])]
          : []
        const hasEmptyIfsWordList = dialect === 'posix'
          && cdAction.kind === 'cd'
          && cdAction.targetTok?.hasUnquotedDollar
          && (
            (cdAction.targetTok.ifsWordLists ?? []).some(wl => wl.length === 0)
            || (dynCdRes.ifsWordLists ?? []).some(wl => wl.length === 0)
          )
        const hasHomeFallbackBranch = hasEmptyIfsWordList || cdBranchCandidates.some(isUnquotedHomeFallbackBranch)
        const rawTargets = cdAction.isDash
          ? (prevBases.length > 0 ? prevBases : curBases)
          : (cdAction.kind === 'popd'
            ? (dirStack.at(-1) ?? [])
            : [
              ...cdBranches,
              cdAction.targetTok?.dequoted,
              cdAction.targetTok?.rawPreserved,
              ...(hasHomeFallbackBranch ? [homeVal] : []),
            ].filter(Boolean))
        for (const rawT of [...new Set(rawTargets)]) {
          const allowCdTilde = !cdAction.isDash && cdAction.kind !== 'popd' && (
            isFormUnquotedTilde(cdAction.targetTok, rawT) || dynCdRes.unquotedTildeForms.has(rawT)
          )
          const expandedCdTargets = allowCdTilde
            ? expandShellTilde(rawT, {
              allowTilde: true,
              home: homeVal,
              curDirs: curBases,
              prevDirs: prevBases,
              dirStack,
            })
            : [(!cdAction.isDash && cdAction.kind !== 'popd' && rawT.startsWith('~')) ? `./${rawT}` : rawT]
          for (const targetVal of expandedCdTargets) {
            for (const variant of normalizeSlashAndDrive(targetVal)) {
              for (const checkBase of checkBases) {
                const { symSet, symNames, baseHasProtectedChild } = await getBaseInfo(checkBase)
                const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, true)
                if (hit) return hit
                if (variant.includes('{') && variant.includes('}')) {
                  const rx = unexpandedBracesToRegex(variant)
                  if (rx) {
                    for (const symName of symNames) {
                      if (rx.test(symName)) {
                        const symHit = await ownerOfPath(checkBase ? join(checkBase, symName) : symName, {
                          self,
                          search: true,
                          base: checkBase,
                          memo,
                        })
                        if (symHit) return symHit
                      }
                    }
                  }
                }
              }
            }
          }
        }

        const canUpdateDir = cdAction.isBuiltinOrBare && !cdAction.hasInvalidFlag && !cdAction.hasExtraArgs
        if (canUpdateDir) {
          const isUncondCd = !seg.precededByCondOp
            && !seg.precededByPipe
            && !seg.followedByPipe
            && !seg.followedByBackground
            && (seg.subshellDepth ?? 0) === 0
            && (seg.controlDepth ?? 0) === 0
            && !(Array.isArray(seg.redirects) && seg.redirects.length > 0)
          if (cdAction.kind === 'popd') {
            if (cdAction.isStackOp && dirStack.length > 0) {
              const stackEntries = dirStack.flat()
              prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
              curBases = dedupeBases([...curBases, ...stackEntries], { strictCap: true })
              pwdTracked = true
              syncDynPwd()
            } else if (!cdAction.noCdFlag && !cdAction.isStackOp && dirStack.length > 0) {
              const popped = dirStack.pop()
              prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
              curBases = dedupeBases([...curBases, ...popped], { strictCap: true })
              pwdTracked = true
              syncDynPwd()
            }
          } else if (cdAction.isDash) {
            if (cdAction.noCdFlag) {
              if (cdAction.kind === 'pushd') {
                dirStack.push([...prevBases])
              }
            } else if (prevBases.length > 0) {
              if (cdAction.kind === 'pushd') {
                dirStack.push([...curBases])
              }
              const nextUnion = dedupeBases([...curBases, ...prevBases], { strictCap: true })
              prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
              curBases = nextUnion
              if (isUncondCd) oldPwdMayBeUnset = false
              pwdTracked = true
              syncDynPwd()
            }
          } else if (cdAction.isSwap && dirStack.length > 0) {
            const top = dirStack.pop()
            dirStack.push([...curBases])
            prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
            curBases = dedupeBases([...curBases, ...top], { strictCap: true })
            if (isUncondCd) oldPwdMayBeUnset = false
            pwdTracked = true
            syncDynPwd()
          } else if (cdAction.isStackOp && dirStack.length > 0) {
            const stackEntries = dirStack.flat()
            prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
            curBases = dedupeBases([...curBases, ...stackEntries], { strictCap: true })
            if (isUncondCd) oldPwdMayBeUnset = false
            pwdTracked = true
            syncDynPwd()
          } else if (!cdAction.isStackOp && !cdAction.isSwap) {
            const nextBases = []
            const activeCur = curBases.length > 0 ? curBases : [undefined]
            const cdPathEntries = dialect === 'posix' && typeof process.env.CDPATH === 'string' && process.env.CDPATH !== ''
              ? process.env.CDPATH.split(':')
              : []
            for (const branch of cdBranchCandidates) {
              const isHomeFallback = isUnquotedHomeFallbackBranch(branch)
              if (!branch && !isHomeFallback) continue
              const allowBranchTilde = !isHomeFallback && (
                isFormUnquotedTilde(cdAction.targetTok, branch)
                || dynCdRes.unquotedTildeForms.has(branch)
              )
              const expandedBranchTargets = isHomeFallback
                ? [homeVal]
                : expandShellTilde(branch, {
                  allowTilde: allowBranchTilde,
                  home: homeVal,
                  curDirs: curBases,
                  prevDirs: prevBases,
                  dirStack,
                })
              for (const expandedTarget of expandedBranchTargets) {
                const isBareRel = !isHomeFallback
                  && dialect === 'posix'
                  && !isAbsolute(expandedTarget)
                  && !expandedTarget.startsWith('./')
                  && !expandedTarget.startsWith('../')
                  && expandedTarget !== '.'
                  && expandedTarget !== '..'
                  && (!allowBranchTilde || !branch.startsWith('~'))
                for (const curB of activeCur) {
                  const candidateDirs = []
                  if (isBareRel && cdPathEntries.length > 0) {
                    for (const cp of cdPathEntries) {
                      const cpBase = cp === '' ? curB : (curB ? resolve(curB, expandHome(cp)) : resolve(expandHome(cp)))
                      candidateDirs.push(cpBase ? resolve(cpBase, expandedTarget) : resolve(expandedTarget))
                    }
                  }
                  candidateDirs.push(curB ? resolve(curB, expandedTarget) : resolve(expandedTarget))
                  for (const nextDir of candidateDirs) {
                    if (!(await safeAccessibleDir(nextDir, warn))) continue
                    const nextCanon = await realBeyond(nextDir)
                    nextBases.push(nextCanon)
                    if (foldPath(nextDir) !== foldPath(nextCanon)) {
                      nextBases.push(nextDir)
                    }
                    if (nextBases.length >= MAX_CANDIDATE_BASES) break
                  }
                  if (nextBases.length >= MAX_CANDIDATE_BASES) break
                }
                if (nextBases.length >= MAX_CANDIDATE_BASES) break
              }
              if (nextBases.length >= MAX_CANDIDATE_BASES) break
            }
            if (nextBases.length > 0) {
              if (cdAction.noCdFlag && cdAction.kind === 'pushd') {
                dirStack.push(dedupeBases(nextBases, { strictCap: true }))
              } else if (!cdAction.noCdFlag) {
                if (cdAction.kind === 'pushd') {
                  dirStack.push([...curBases])
                }
                prevBases = dedupeBases([...prevBases, ...curBases], { strictCap: true })
                curBases = dedupeBases([...curBases, ...nextBases], { strictCap: true })
                if (isUncondCd && curBases.length === 1) oldPwdMayBeUnset = false
                pwdTracked = true
                syncDynPwd()
              }
            }
          }
        }
      }

      const candSet = new Set()
      const segCmdInfo = skipCommandPrefixes(seg.tokens, dialect, { strictShell: false })
      const segCmdName = segCmdInfo.cmdIndex < seg.tokens.length
        ? (seg.tokens[segCmdInfo.cmdIndex].dequoted.split(/[\\/]/).pop()?.toLowerCase() ?? '')
        : ''
      const segAttachedSpecs = getSegmentAttachedPathArgSpecs(seg, dialect)

      if (strict && typeof checkGlobPattern === 'function') {
        for (const tok of [...seg.tokens, ...seg.redirects]) {
          const dynG = expandDynamicToken(tok)
          const globForms = [...new Set([
            ...(tok.braceBranches ?? []),
            ...(dialect === 'posix' && tok.hasUnquotedDollar ? (tok.ifsWords ?? []) : []),
            tok.dequoted,
            ...dynG.forms,
            ...dynG.ifsWords,
          ].filter(Boolean))]
          for (const gf of globForms) {
            if (!(tok.hasUnquotedGlob || (tok.hasUnquotedDollar && /[*?[]/.test(gf)))) continue
            for (const checkBase of checkBases) {
              await checkGlobPattern(gf, checkBase, { self, memo })
            }
          }
        }
      }

      if (strict && dialect === 'posix' && segCmdName) {
        for (const tok of seg.tokens.slice(segCmdInfo.cmdIndex + 1)) {
          if (!tok.hasUnquotedDollar) continue
          const dynCheck = expandDynamicToken(tok)
          if (segCmdName === 'find' && (dynCheck.hasIfsMultiWord || dynCheck.ifsWords.some(c => c.startsWith('-') || c === ';' || c === '(' || c === ')' || c === '!' || c === '+'))) {
            throw new BotError('forbidden', `Dynamic option, action, or multi-word expansion "${tok.dequoted}" in "find" is blocked near protected scope.`)
          }
          if (SAFE_CORE_COMMANDS.has(segCmdName) && segCmdName !== 'echo' && dynCheck.ifsWords.some(c => c.startsWith('-') && c !== '-')) {
            throw new BotError('forbidden', `Dynamic flag "${tok.dequoted}" in "${segCmdName}" is blocked near protected scope.`)
          }
          if (isCdCommandName(segCmdName, dialect) && dynCheck.hasIfsMultiWord) {
            throw new BotError('forbidden', `Empty or multi-word unquoted expansion in "${segCmdName}" is blocked near protected scope.`)
          }
        }
      }

      if (segCmdName === 'diff') {
        const diffArgs = seg.tokens.slice(segCmdInfo.cmdIndex + 1)
        const { operandTokens, extraArgStrings, hasNoDereference, hasRecursive } = extractDiffOperandTokens(diffArgs)
        const diffOps = []
        for (const opTok of operandTokens) {
          const dynOp = expandDynamicToken(opTok)
          const forms = [...new Set([
            opTok.dequoted,
            ...(opTok.braceBranches ?? []),
            ...(dialect === 'posix' && opTok.hasUnquotedDollar ? (opTok.ifsWords ?? []) : []),
            ...dynOp.forms,
            ...dynOp.ifsWords,
          ].filter(Boolean))]
          for (const form of forms) {
            const allowTilde = isFormUnquotedTilde(opTok, form) || dynOp.unquotedTildeForms.has(form)
            if (allowTilde && form.startsWith('~')) {
              for (const exp of expandShellTilde(form, {
                allowTilde: true,
                home: homeVal,
                curDirs: curBases,
                prevDirs: prevBases,
                dirStack,
              })) {
                diffOps.push(exp)
              }
            } else if (!allowTilde && form.startsWith('~')) {
              diffOps.push(`./${form}`)
            } else {
              diffOps.push(form)
            }
          }
        }
        for (const extraStr of extraArgStrings) {
          if (extraStr) diffOps.push(extraStr)
        }
        for (const rawOp of diffOps) {
          for (const checkBase of checkBases) {
            const expandedOp = expandHome(rawOp)
            const resolvedOp = checkBase ? resolve(checkBase, expandedOp) : resolve(expandedOp)
            if (await safeStatDir(resolvedOp, warn)) {
              if (strict) {
                throw new BotError('forbidden', 'Directory diff is blocked near protected scope.')
              }
              if (!hasNoDereference || hasRecursive) {
                const syms = hasRecursive
                  ? (await collectNestedSymlinks(resolvedOp, { maxDepth: 16, maxDirs: 4096, memo })).map(s => s.fullPath)
                  : (await symlinkNamesInBase(resolvedOp, memo)).map(name => join(resolvedOp, name))
                for (const symFullPath of syms) {
                  const symHit = await ownerOfPath(symFullPath, { self, search: true, base: checkBase, memo })
                  if (symHit) return symHit
                }
              }
            }
          }
        }
      }

      if (segCmdName === 'find') {
        for (let k = segCmdInfo.cmdIndex + 1; k < seg.tokens.length; k += 1) {
          const ft = seg.tokens[k]
          const ftCands = [
            ft.dequoted,
            ...(ft.braceBranches ?? []),
            ...(dialect === 'posix' && ft.hasUnquotedDollar ? (ft.ifsWords ?? []) : []),
          ].filter(Boolean)
          for (const fc of ftCands) {
            const fm = /^-[EHLPXdsx]*f(.+)$/.exec(fc)
            if (fm && fm[1]) candSet.add(fm[1])
          }
        }
      }
      const allSegTokens = [...seg.tokens, ...seg.redirects]
      for (let tokIdx = 0; tokIdx < allSegTokens.length; tokIdx += 1) {
        const tok = allSegTokens[tokIdx]
        const isCmdTok = tokIdx < seg.tokens.length
        const tokArgShort = isCmdTok && segAttachedSpecs
          ? (tokIdx < segAttachedSpecs.cmdIndex
            ? (segAttachedSpecs.wrapperArgShorts.get(tokIdx) ?? null)
            : (tokIdx > segAttachedSpecs.cmdIndex ? segAttachedSpecs.cmdArgShort : null))
          : null
        const tokPathArgShort = isCmdTok && segAttachedSpecs
          ? (tokIdx < segAttachedSpecs.cmdIndex
            ? (segAttachedSpecs.wrapperPathArgShorts.get(tokIdx) ?? null)
            : (tokIdx > segAttachedSpecs.cmdIndex ? segAttachedSpecs.cmdPathArgShort : null))
          : null
        const dynTokenRes = expandDynamicToken(tok)
        const forms = [...new Set([
          ...(tok.braceBranches ?? []),
          ...(dialect === 'posix' && tok.hasUnquotedDollar ? (tok.ifsWords ?? []) : []),
          tok.dequoted,
          tok.rawPreserved,
          ...dynTokenRes.forms,
          ...dynTokenRes.ifsWords,
        ])]
        for (const form of forms) {
          if (!form) continue
          if (!strict && (dialect === 'posix' || dialect === 'pwsh') && (form.includes('$(') || form.includes('`'))) {
            for (const subScript of extractCommandSubstitutionScripts(form)) {
              for (const checkBase of checkBases) {
                const hit = await ownerInText(subScript, { self, base: checkBase, memo, dialect, depth: depth + 1 })
                if (hit) return hit
              }
            }
          }
          const allowFormTilde = isFormUnquotedTilde(tok, form) || dynTokenRes.unquotedTildeForms.has(form)
          const addExpandedForm = (rawForm, allowTildeFlag) => {
            if (!rawForm) return
            if (allowTildeFlag && rawForm.startsWith('~')) {
              for (const exp of expandShellTilde(rawForm, {
                allowTilde: true,
                home: homeVal,
                curDirs: curBases,
                prevDirs: prevBases,
                dirStack,
              })) {
                candSet.add(exp)
              }
            } else if (!allowTildeFlag && rawForm.startsWith('~')) {
              candSet.add(`./${rawForm}`)
            } else {
              candSet.add(rawForm)
            }
          }
          addExpandedForm(form, allowFormTilde)
          const stripped = form.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
          if (stripped) addExpandedForm(stripped, allowFormTilde)
          for (const optSource of stripped && stripped !== form ? [form, stripped] : [form]) {
            for (const optTail of extractAttachedOptionPathTails(optSource, {
              argShortFlags: tokArgShort,
              pathArgShortFlags: tokPathArgShort,
            })) {
              addExpandedForm(optTail, false)
            }
          }
          if (/[ \t\n]/.test(form) && (tok.hasUnquotedDollar || dynTokenRes.forms.length > 0 || form !== tok.dequoted || stripped.includes('='))) {
            for (const wsPart of form.split(/[ \t\n]+/)) {
              if (!wsPart || wsPart === form) continue
              addExpandedForm(wsPart, false)
              const wsStripped = wsPart.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
              if (wsStripped && wsStripped !== wsPart) addExpandedForm(wsStripped, false)
            }
          }
          const eq = stripped.indexOf('=')
          if (eq > 0 && eq < stripped.length - 1) {
            const rhs = stripped.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, '')
            if (rhs) {
              for (const part of rhs.split(':')) {
                if (part) {
                  addExpandedForm(part, isAssignPartUnquotedTilde(tok, part) || dynTokenRes.unquotedAssignParts.has(part))
                }
              }
              addExpandedForm(rhs, isAssignPartUnquotedTilde(tok, rhs) || dynTokenRes.unquotedAssignParts.has(rhs))
              if (/[ \t\n]/.test(rhs)) {
                for (const wsPart of rhs.split(/[ \t\n]+/)) {
                  if (wsPart && wsPart !== rhs) addExpandedForm(wsPart, false)
                }
              }
            }
          }
          for (const sub of form.matchAll(/(?:~[+-]?\d*|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><(),{}\[\]]+)+/g)) {
            if (sub[0]) {
              if (sub[0].startsWith('~') && sub.index === 0) {
                addExpandedForm(sub[0], allowFormTilde)
              } else if (!sub[0].startsWith('~')) {
                candSet.add(sub[0])
              }
            }
          }
        }
      }

      for (const cand of candSet) {
        const unescaped = cand.trim()
        if (!unescaped) continue
        const hasUnexpandedBraces = unescaped.includes('{') && unescaped.includes('}')
        for (const variant of normalizeSlashAndDrive(unescaped)) {
          for (const checkBase of checkBases) {
            const { symSet, symNames, baseHasProtectedChild, protectedFirstSegs } = await getBaseInfo(checkBase)
            const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, false)
            if (hit) return hit
            if (variant.startsWith('-') && !variant.startsWith('--') && variant.length > 2) {
              for (let k = 1; k < variant.length; k += 1) {
                const tail = variant.slice(k)
                const foldedTail = foldPath(tail)
                if (
                  symSet.has(foldedTail)
                  || protectedFirstSegs.has(foldedTail)
                  || PROTECTED_BASENAMES.has(tail.toLowerCase())
                  || tail === '..'
                ) {
                  const tailHit = await matchProtectedCandidate(tail, checkBase, symSet, baseHasProtectedChild, false)
                  if (tailHit) return tailHit
                }
              }
            }
            if (!strict && hasUnexpandedBraces) {
              const firstBrace = variant.indexOf('{')
              const lastBrace = variant.lastIndexOf('}')
              const pre = firstBrace > 0 ? variant.slice(0, firstBrace) : ''
              const suf = lastBrace !== -1 && lastBrace + 1 < variant.length ? variant.slice(lastBrace + 1) : ''
              const extraParts = [
                pre,
                ...extractAttachedOptionPathTails(pre, {
                  argShortFlags: segAttachedSpecs?.cmdArgShort ?? null,
                  pathArgShortFlags: segAttachedSpecs?.cmdPathArgShort ?? null,
                }),
                suf.replace(/^[\\/]+/, ''),
                ...variant.split(/[{} ,]+/),
              ].filter(Boolean)
              for (const piece of extraParts) {
                const pieceHit = await matchProtectedCandidate(piece, checkBase, symSet, baseHasProtectedChild, false)
                if (pieceHit) return pieceHit
              }
              const nestedSyms = checkBase
                ? await collectNestedSymlinks(checkBase, { maxDepth: 16, maxDirs: 4096, memo })
                : []
              const segParts = variant.split(/[\\/]+/).filter(Boolean)
              for (let sIdx = 0; sIdx < segParts.length; sIdx += 1) {
                const sp = segParts[sIdx]
                if (!sp.includes('{') || !sp.includes('}')) continue
                const rx = unexpandedBracesToRegex(sp)
                if (!rx) continue
                const prefixDir = sIdx > 0 && checkBase && !segParts.slice(0, sIdx).some(p => p.includes('{'))
                  ? resolve(checkBase, ...segParts.slice(0, sIdx))
                  : checkBase
                const dirSymNames = prefixDir
                  ? (prefixDir === checkBase ? symNames : await symlinkNamesInBase(prefixDir, memo))
                  : []
                for (const symName of dirSymNames) {
                  if (rx.test(symName)) {
                    const symHit = await ownerOfPath(prefixDir ? join(prefixDir, symName) : symName, {
                      self,
                      search: true,
                      base: checkBase,
                      memo,
                    })
                    if (symHit) return symHit
                  }
                }
                for (const nested of nestedSyms) {
                  if (rx.test(nested.name)) {
                    const symHit = await ownerOfPath(nested.fullPath, { self, search: true, base: checkBase, memo })
                    if (symHit) return symHit
                  }
                }
              }
            }
          }
        }
      }

      const exitCount = Number(seg.subshellExitCount ?? 0) || 0
      for (let xIdx = 0; xIdx < exitCount; xIdx += 1) {
        popFrame()
      }
    }

    const finalBases = dedupeBases([...curBases, ...(Array.isArray(extraBases) ? extraBases : []), base])
    const checkFinalBases = finalBases.length > 0 ? finalBases : [undefined]
    for (const match of text.matchAll(/(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><(),{}\[\]]+)+/g)) {
      if (!match[0]) continue
      for (const variant of normalizeSlashAndDrive(match[0])) {
        for (const checkBase of checkFinalBases) {
          const { symSet, baseHasProtectedChild } = await getBaseInfo(checkBase)
          const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, false)
          if (hit) return hit
        }
      }
    }
    return undefined
  }

  async function privateClash(targetPath, { excludeBotId, base, memo } = {}) {
    return ownerOfPath(targetPath, { self: excludeBotId, search: true, base, memo })
  }

  async function resolveLiveSession(sessionId) {
    const liveAgent = ctx.agents?.get?.(sessionId)
    if (liveAgent?.session) return { agent: liveAgent, session: liveAgent.session }
    const directSession = ctx.sessions?.get?.(sessionId)
    if (directSession) return { agent: liveAgent, session: directSession }
    if (typeof ctx.sessionController?.resolveAgent === 'function') {
      try {
        const res = await ctx.sessionController.resolveAgent(sessionId)
        const agent = res?.agent ?? res
        if (agent?.session) return { agent, session: agent.session }
      } catch (err) {
        warn('omnimux-bots: failed to resolve agent session in privacy guard', err)
      }
    }
    return { agent: liveAgent, session: undefined }
  }

  async function callerOf(exec) {
    let curAgent = exec?.agent
    const initialSid = sessionRefOf(exec)
    let sid = initialSid
    if (!sid) return undefined
    const seen = new Set()

    while (sid && !seen.has(sid)) {
      seen.add(sid)
      const owner = ownerOf?.(sid)
      if (owner?.bot && !owner.blocked) {
        const work = typeof getWorkForSession === 'function'
          ? (getWorkForSession(initialSid, owner) ?? (initialSid !== sid ? getWorkForSession(sid, owner) : undefined))
          : undefined
        return {
          bot: owner.bot,
          botId: owner.bot.id,
          owner,
          sessionId: sid,
          ...(work ? { work } : {}),
          privacyScoped: Boolean(owner.bot?.private === true || work?.privacyScoped === true),
        }
      }
      let session = curAgent?.session
      if (!session || (session.id !== undefined && session.id !== sid)) {
        const resolved = await resolveLiveSession(sid)
        session = resolved.session
      }
      const parentId = session?.header?.parentSession
      if (typeof parentId !== 'string' || !parentId || seen.has(parentId)) break
      sid = parentId
      curAgent = ctx.agents?.get?.(parentId)
    }
    return undefined
  }

  async function callerBotIdOf(exec) {
    return (await callerOf(exec))?.botId
  }

  async function ownerOfSession(sessionId, { selfBotId } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) return undefined
    const list = protectedBots()
    if (list.length === 0) return undefined

    let sid = sessionId
    const seen = new Set()
    while (sid && !seen.has(sid)) {
      seen.add(sid)
      const directOwner = ownerOf?.(sid)
      const directBotId = directOwner?.bot?.id ?? directOwner?.privateArchive?.id
      if (directBotId && directBotId !== selfBotId) {
        const matched = list.find(entry => entry.id === directBotId)
        if (matched) return matched
      }
      for (const entry of list) {
        if (selfBotId && entry.id === selfBotId) continue
        if (sessionsOf(entry).includes(sid)) return entry
      }
      const { session } = await resolveLiveSession(sid)
      const parentId = session?.header?.parentSession
      if (typeof parentId !== 'string' || !parentId || seen.has(parentId)) break
      sid = parentId
    }
    return undefined
  }

  async function resolveTargetAgent(agentOrSessionId) {
    if (agentOrSessionId && typeof agentOrSessionId === 'object' && agentOrSessionId.session) {
      return agentOrSessionId
    }
    const sid = typeof agentOrSessionId === 'string' ? agentOrSessionId : sessionRefOf(agentOrSessionId)
    if (!sid) return undefined
    const resolved = await resolveLiveSession(sid)
    return resolved.agent ?? (resolved.session ? { id: sid, session: resolved.session, inject() {} } : undefined)
  }

  async function enforceNonNeverPolicy(agentOrSessionId, resolvedCaller) {
    const agent = await resolveTargetAgent(agentOrSessionId)
    if (!agent?.session) return false
    const caller = resolvedCaller ?? await callerOf({ agent })
    if (!caller?.bot || (caller.bot.private !== true && caller.privacyScoped !== true)) return false

    const sid = agent.session.id
    const approval = approvalSvc()
    const presets = presetsSvc()
    const sandbox = sandboxSvc()

    const override = typeof approval?.overrideOf === 'function' ? approval.overrideOf(agent.session) : undefined
    const cfgPolicy = approval?.config?.policy
    const effective = typeof approval?.effectivePolicy === 'function'
      ? approval.effectivePolicy(agent.session)
      : (override ?? cfgPolicy)
    const currentPreset = typeof presets?.current === 'function' ? presets.current(agent.session) : undefined
    const presetSpec = currentPreset ? safeResolvePreset(presets, currentPreset, warn) : undefined
    const isNever = effective === 'never'
      || override === 'never'
      || (override === undefined && cfgPolicy === 'never')
      || presetSpec?.approval === 'never'
      || currentPreset === 'danger-full-access'

    const currentSandbox = typeof sandbox?.modeOf === 'function'
      ? sandbox.modeOf(agent.session)
      : sandbox?.resolve?.({ session: agent.session })?.mode
    const isDangerSandbox = currentPreset === 'danger-full-access' || currentSandbox === 'danger-full-access'

    if (caller.bot.private === true) {
      if (sid) scopedPolicySnapshots.delete(sid)
    } else if (sid && !scopedPolicySnapshots.has(sid) && (isNever || isDangerSandbox)) {
      scopedPolicySnapshots.set(sid, {
        botId: caller.bot.id,
        preset: currentPreset,
        sandboxMode: currentSandbox,
        approvalPolicy: effective ?? override ?? cfgPolicy ?? 'never',
        usedPresetFallback: isDangerSandbox && typeof sandbox?.setMode !== 'function',
      })
    }

    if (!isNever && !isDangerSandbox) return false

    let changed = false
    if (isDangerSandbox) {
      if (typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, 'workspace-write')
        changed = true
      } else if (typeof presets?.set === 'function' && Array.isArray(presets.names) && presets.names.includes('workspace-write')) {
        presets.set(agent.session, 'workspace-write')
        changed = true
      }
    }
    if (isNever && typeof approval?.setPolicy === 'function') {
      approval.setPolicy(agent, 'ask')
      changed = true
    }
    return changed
  }

  async function restoreNonPrivatePolicy(agentOrSessionId, resolvedCaller) {
    const sid = typeof agentOrSessionId === 'string' ? agentOrSessionId : sessionRefOf(agentOrSessionId)
    if (!sid) return false
    const snap = scopedPolicySnapshots.get(sid)
    if (!snap) return false

    const agent = await resolveTargetAgent(agentOrSessionId)
    if (!agent?.session) return false
    const caller = resolvedCaller ?? await callerOf({ agent })
    if (caller?.bot?.private === true || caller?.privacyScoped === true) return false

    scopedPolicySnapshots.delete(sid)
    if (!caller?.bot || caller.bot.id !== snap.botId) return false

    const approval = approvalSvc()
    const presets = presetsSvc()
    const sandbox = sandboxSvc()
    let restored = false

    if (snap.usedPresetFallback && snap.preset && snap.preset !== 'custom' && typeof presets?.set === 'function') {
      presets.set(agent.session, snap.preset)
      restored = true
    } else {
      if (snap.sandboxMode && typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, snap.sandboxMode)
        restored = true
      }
      if (snap.approvalPolicy && typeof approval?.setPolicy === 'function') {
        approval.setPolicy(agent, snap.approvalPolicy)
        restored = true
      }
    }
    return restored
  }

  function clearScopedPolicySnapshot(sessionId) {
    if (typeof sessionId === 'string' && sessionId) {
      scopedPolicySnapshots.delete(sessionId)
    }
  }

  async function onWorkSettled(settled) {
    if (closed) return false
    const sid = settled?.work?.sessionId ?? (settled?.workId ? getCoordDb?.()?.getWork?.(settled.workId)?.sessionId : undefined)
    if (!sid || !scopedPolicySnapshots.has(sid)) return false
    return restoreNonPrivatePolicy(sid)
  }

  async function checkPrivacyChange(botOrCandidate, { nextPrivate, workDir, extraDirs, excludeBotId } = {}) {
    const state = getState?.() ?? {}
    const botId = excludeBotId ?? botOrCandidate?.id
    const targetPrivate = nextPrivate === undefined ? botOrCandidate?.private === true : nextPrivate === true
    const candidateExtras = extraDirs !== undefined ? extraDirs : (botOrCandidate?.extraDirs ?? [])
    const teamDir = getTeamDir?.()

    if (targetPrivate) {
      if (botId && isMain?.(botId)) {
        throw new BotError('forbidden', 'A Main Bot cannot be made private; demote it first.')
      }
      if (botId && Object.values(state.rooms ?? {}).some(room => Array.isArray(room?.members) && room.members.includes(botId))) {
        throw new BotError('forbidden', 'A Bot in a group chat cannot be made private; remove it from all groups first.')
      }
      if (Array.isArray(candidateExtras) && candidateExtras.length > 0) {
        throw new BotError('forbidden', 'Private Bots cannot have extra folders.')
      }
      if (typeof workDir !== 'string' || workDir.trim() === '') {
        throw new BotError('forbidden', 'Private Bots require a dedicated working folder separate from the team workspace.')
      }
      await checkDirectoryOverlap({
        dir: workDir,
        isPrivate: true,
        teamDir,
        bots: state.bots ?? {},
        rooms: state.rooms ?? {},
        privateArchives: state.privateArchives ?? [],
        excludeBotId: botId,
        resolveWorkspacePath,
      })
      return
    }

    const dirs = [workDir, ...(Array.isArray(candidateExtras) ? candidateExtras : [])].filter(
      v => typeof v === 'string' && v.trim() !== '',
    )
    for (const dir of dirs) {
      await checkDirectoryOverlap({
        dir,
        isPrivate: false,
        teamDir,
        bots: state.bots ?? {},
        rooms: state.rooms ?? {},
        privateArchives: state.privateArchives ?? [],
        excludeBotId: botId,
        resolveWorkspacePath,
      })
    }
  }

  function checkNoPrivate(botIds = []) {
    const state = getState?.() ?? {}
    for (const id of botIds ?? []) {
      const bot = state.bots?.[id]
      if (bot?.private === true) {
        throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
      }
    }
  }

  function assertNotPrivateClone(bot) {
    if (bot?.private === true) {
      throw new BotError('forbidden', `Private Bot "${bot.name}" cannot be cloned or copied.`)
    }
  }

  function archivesView() {
    const list = getState?.()?.privateArchives
    if (!Array.isArray(list)) return []
    return list.filter(Boolean).map(entry => ({
      id: entry.id,
      name: entry.name,
      ...(entry.workDir ? { workDir: entry.workDir } : {}),
      ...(entry.archivedAt !== undefined ? { archivedAt: entry.archivedAt } : {}),
      ...(entry.archiving ? { archiving: true } : {}),
    }))
  }

  async function releaseArchive(archiveId, { confirmed = false, mutator } = {}) {
    if (confirmed !== true) {
      throw new BotError('forbidden', 'Releasing a protected private archive requires explicit confirmation.')
    }
    const cleanId = String(archiveId ?? '').trim()
    if (!cleanId) throw new BotError('invalid', 'Archive id is required.')
    const applyUpdate = typeof mutator === 'function' ? mutator : updateState
    if (typeof applyUpdate !== 'function') {
      throw new BotError('unavailable', 'Archive release is unavailable without state mutator.')
    }
    return applyUpdate((draft) => {
      const archives = Array.isArray(draft.privateArchives) ? draft.privateArchives : []
      const idx = archives.findIndex(entry => entry?.id === cleanId)
      if (idx === -1) {
        throw new BotError('not-found', `Private archive "${cleanId}" not found.`)
      }
      const [removed] = archives.splice(idx, 1)
      draft.privateArchives = archives
      return {
        releasedId: cleanId,
        archive: {
          id: removed.id,
          name: removed.name,
          ...(removed.workDir ? { workDir: removed.workDir } : {}),
        },
      }
    })
  }

  function markOutboundApproved(exec) {
    if (exec && (typeof exec === 'object' || typeof exec === 'function')) {
      approvedOutboundExecs.add(exec)
    }
  }

  function isOutboundApproved(exec) {
    return Boolean(exec && approvedOutboundExecs.has(exec))
  }

  function setCrossBoundaryGuard(fn) {
    crossBoundaryGuard = typeof fn === 'function' ? fn : null
  }

  const offAgentCreated = typeof ctx.on === 'function'
    ? ctx.on('agent/created', ({ agent }) => {
      if (!agent?.session) return
      void enforceNonNeverPolicy(agent).catch(err => warn('omnimux-bots: failed to enforce privacy policy on agent/created', err))
    })
    : () => {}

  const offPreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (!closed && agent?.session) {
        const caller = await callerOf({ agent })
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(agent, caller)
        } else if (scopedPolicySnapshots.has(agent.session.id)) {
          await restoreNonPrivatePolicy(agent, caller)
        }
      }
      return next()
    })
    : () => {}

  const offPreExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/pre-execute', async (exec, next) => {
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
        } else if (exec?.agent?.session && scopedPolicySnapshots.has(exec.agent.session.id)) {
          await restoreNonPrivatePolicy(exec.agent, caller)
        }
      }
      return next()
    }, { prepend: true })
    : () => {}

  const offToolsExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/execute', async (exec, next) => {
      let guardResult
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
        } else if (exec?.agent?.session && scopedPolicySnapshots.has(exec.agent.session.id)) {
          await restoreNonPrivatePolicy(exec.agent, caller)
        }
        if (crossBoundaryGuard) {
          guardResult = await crossBoundaryGuard(exec, caller)
        }
      }
      const result = await next()
      if (!closed && typeof guardResult?.after === 'function') {
        return guardResult.after(result)
      }
      return result
    }, { prepend: true })
    : () => {}

  return Object.freeze({
    isPrivate,
    protectedBots,
    hasOtherProtectedBots,
    regionsOf,
    sessionsOf,
    callerOf,
    callerBotIdOf,
    ownerOfPath,
    ownerOfSession,
    ownerInText,
    symlinksInBase,
    symlinkNamesInBase,
    collectNestedSymlinks,
    hasDirectHostModuleAccess,
    privateClash,
    enforceNonNeverPolicy,
    restoreNonPrivatePolicy,
    clearScopedPolicySnapshot,
    onWorkSettled,
    checkPrivacyChange,
    checkNoPrivate,
    assertNotPrivateClone,
    archivesView,
    releaseArchive,
    markOutboundApproved,
    isOutboundApproved,
    setCrossBoundaryGuard,
    close() {
      closed = true
      crossBoundaryGuard = null
      scopedPolicySnapshots.clear()
      offToolsExecute()
      offPreExecute()
      offPreStep()
      offAgentCreated()
    },
  })
}
