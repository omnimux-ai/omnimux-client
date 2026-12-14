import { BotError } from './state.js'

export const HOST_MODULE_RE = /(?:['"`])(?:node:)?(?:fs(?:\/promises)?|child_process|sqlite|worker_threads|vm|inspector(?:\/promises)?|module|cluster|v8)(?:['"`])|(?:['"`])better-sqlite3(?:['"`])|\b(?:createRequire|getBuiltinModule)\b|\bprocess\s*(?:\?\s*\.\s*|\.\s*)(?:binding|dlopen|getBuiltinModule|mainModule)\b|\bprocess\s*(?:\?\s*\.\s*)?\[\s*['"`](?:binding|dlopen|getBuiltinModule|mainModule)['"`]\s*\]/i

export const SHELL_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

export const SHELL_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/

export const SHELL_APPEND_RE = /^([A-Za-z_][A-Za-z0-9_]*)\+=(.*)$/

export const SHELL_INDEXED_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)\[[^\]]*\]\+?=(.*)$/

export const PWSH_VAR_TOKEN_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)$/

export const SHELL_ASSIGN_PREFIXES = new Set(['export', 'local', 'readonly', 'declare', 'typeset'])

export const SHELL_COMPOUND_PREFIXES = new Set([
  '{', '!', 'if', 'then', 'elif', 'else', 'do', 'coproc',
  'while', 'until', 'select', 'function',
])

export const DANGEROUS_ENV_VARS = new Set([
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

export const DANGEROUS_ENV_PREFIXES = ['LD_', 'DYLD_', 'BASH_FUNC_', 'LUA_INIT', 'LUA_PATH', 'LUA_CPATH']

export function isDangerousEnvVar(name) {
  if (typeof name !== 'string' || !name) return false
  if (DANGEROUS_ENV_VARS.has(name)) return true
  return DANGEROUS_ENV_PREFIXES.some(prefix => name.startsWith(prefix))
}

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

export function decodeAnsiCSequence(text, startIdx) {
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

export const SHELL_INTERPRETER_NAMES = new Set(['sh', 'bash', 'zsh', 'dash'])

export function findMatchingParamBrace(str, openIdx) {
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

export function stripOuterQuotes(value) {
  if (typeof value !== 'string' || value.length < 2) return value
  const first = value[0]
  const last = value[value.length - 1]
  if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
    return value.slice(1, -1)
  }
  return value
}

export function stripShellLineContinuations(text, dialect = 'posix') {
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

export function checkBareDollarStrict(str, dollarIdx, quote) {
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

export function unexpandedBracesToRegex(seg) {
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
