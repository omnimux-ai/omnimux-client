import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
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
const PWSH_VAR_TOKEN_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)$/
const SHELL_ASSIGN_PREFIXES = new Set(['export', 'local', 'readonly', 'declare', 'typeset'])
const SHELL_COMMAND_PREFIXES = new Set(['command', 'builtin', 'env', 'nohup', 'time'])
const PROTECTED_BASENAMES = new Set([
  'coordination.sqlite', 'coordination.sqlite-wal', 'coordination.sqlite-shm',
  'chat-index.sqlite', 'chat-index.sqlite-wal', 'chat-index.sqlite-shm',
  'usage.sqlite', 'usage.sqlite-wal', 'usage.sqlite-shm',
  'host.lock', 'journal.jsonl', 'pending.json', 'mcp.json', 'telemetry.json',
])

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

function parseSequenceBody(body, maxBranches = 64) {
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

export function expandBraceAlternations(token, {
  maxBranches = 64,
  maxSpans = 64,
  maxDepth = 4,
  unquotedMask,
  requireComma = false,
  allowSequence = false,
} = {}) {
  if (typeof token !== 'string' || token.trim() === '') return []
  if (!token.includes('{')) return [token]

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
  if (initialMask && !initialMask.some(v => (v & 1) !== 0)) return [token]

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
  if (overflowed || hasRemaining) {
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
    return [...fallback].slice(0, maxBranches)
  }

  return [...new Set(current.map(c => c.str))]
}

function decodeAnsiCSequence(text, startIdx) {
  let out = ''
  let raw = "$'"
  let i = startIdx
  while (i < text.length) {
    const ch = text[i]
    raw += ch
    if (ch === "'") return { dequoted: out, rawPreserved: raw, nextIndex: i }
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
      else if (esc === 'x') {
        const hex = text.slice(i + 1, i + 3).match(/^[0-9a-fA-F]{1,2}/)?.[0]
        if (hex) {
          out += String.fromCharCode(Number.parseInt(hex, 16))
          raw += hex
          i += hex.length
        } else {
          out += 'x'
        }
      } else if (esc === 'u') {
        const hex = text.slice(i + 1, i + 5).match(/^[0-9a-fA-F]{1,4}/)?.[0]
        if (hex) {
          out += String.fromCodePoint(Number.parseInt(hex, 16))
          raw += hex
          i += hex.length
        } else {
          out += 'u'
        }
      } else {
        out += esc
      }
    } else {
      out += ch
    }
    i += 1
  }
  return { dequoted: out, rawPreserved: raw, nextIndex: text.length - 1 }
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

function expandParamString(str, { vars, dialect = 'posix', updateVars = false, depth = 0, maxVariants = 32 } = {}) {
  if (typeof str !== 'string' || !str.includes('$') || depth >= 4) {
    return { primary: str, variants: [str] }
  }

  let matchIdx = -1
  let tokenEnd = -1
  let primaryRepl = null
  let replVariants = null

  for (let i = 0; i < str.length; i += 1) {
    if (str[i] !== '$') continue
    if (str[i + 1] === '{') {
      const closeIdx = findMatchingParamBrace(str, i + 1)
      if (closeIdx === -1) continue
      const inner = str.slice(i + 2, closeIdx)
      if (dialect === 'posix') {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-=+?])([\s\S]*))?$/.exec(inner)
        if (!m) {
          i = closeIdx
          continue
        }
        const [, varName, op, expr = ''] = m
        const isSet = vars.has(varName)
        const curVal = vars.get(varName) ?? ''
        if (!op) {
          primaryRepl = isSet ? curVal : ''
          replVariants = isSet ? [curVal] : ['', str.slice(i, closeIdx + 1)]
        } else {
          const exprRes = expandParamString(expr, { vars, dialect, updateVars: false, depth: depth + 1, maxVariants: 8 })
          const exprCandidates = new Set()
          for (const v of exprRes.variants) {
            const dequoted = stripOuterQuotes(v)
            if (v.includes('{')) {
              for (const b of expandBraceAlternations(dequoted, { maxBranches: 16, requireComma: true, allowSequence: true })) {
                exprCandidates.add(b)
              }
            } else {
              exprCandidates.add(dequoted)
            }
            if (dequoted !== v) exprCandidates.add(v)
          }
          const primaryExpr = stripOuterQuotes(exprRes.primary)
          const isNonEmpty = curVal !== ''
          const useAlt = op.startsWith(':') ? isNonEmpty : isSet
          if (op === ':+' || op === '+') {
            primaryRepl = useAlt ? primaryExpr : ''
          } else {
            primaryRepl = useAlt ? curVal : primaryExpr
          }
          if ((op === ':=' || op === '=') && !useAlt && updateVars && (vars.size < 64 || vars.has(varName))) {
            vars.set(varName, primaryExpr.slice(0, 4096))
          }
          replVariants = [...new Set([primaryRepl, curVal, ...exprCandidates])]
        }
        matchIdx = i
        tokenEnd = closeIdx + 1
        break
      }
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
      primaryRepl = vars.get(varName)
      replVariants = [primaryRepl]
      matchIdx = i
      tokenEnd = closeIdx + 1
      break
    }

    const bareMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(str.slice(i + 1))
    if (bareMatch) {
      const varName = bareMatch[0]
      const full = str.slice(i, i + 1 + varName.length)
      if (vars.has(varName)) {
        primaryRepl = vars.get(varName)
        replVariants = [primaryRepl]
      } else if (dialect === 'posix') {
        primaryRepl = full
        replVariants = [full, '']
      } else {
        i += varName.length
        continue
      }
      matchIdx = i
      tokenEnd = i + 1 + varName.length
      break
    }
  }

  if (matchIdx === -1) {
    return { primary: str, variants: [str] }
  }

  const prefix = str.slice(0, matchIdx)
  const rest = str.slice(tokenEnd)
  const restRes = expandParamString(rest, { vars, dialect, updateVars, depth: depth + 1, maxVariants: 8 })
  const primary = `${prefix}${primaryRepl}${restRes.primary}`
  const variants = new Set([primary])
  for (const r of replVariants) {
    for (const tail of restRes.variants) {
      if (variants.size >= maxVariants) break
      variants.add(`${prefix}${r}${tail}`)
    }
    if (variants.size >= maxVariants) break
  }
  return { primary, variants: [...variants] }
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

export function extractSubshellScriptsFromSegment(seg, dialect = 'posix') {
  const tokens = seg?.tokens
  if (!Array.isArray(tokens) || tokens.length < 3 || dialect !== 'posix') return []
  let i = 0
  while (i < tokens.length) {
    const val = tokens[i].dequoted
    if (SHELL_ASSIGN_RE.test(val) || SHELL_ASSIGN_PREFIXES.has(val.toLowerCase()) || SHELL_COMMAND_PREFIXES.has(val.toLowerCase())) {
      i += 1
      continue
    }
    break
  }
  if (i >= tokens.length) return []
  const cmdCandidates = [tokens[i].dequoted, ...(tokens[i].braceBranches ?? [])].filter(Boolean)
  const isShellCmd = cmdCandidates.some((cmd) => {
    const baseName = cmd.split(/[\\/]/).pop()?.toLowerCase() ?? ''
    return SHELL_INTERPRETER_NAMES.has(baseName)
  })
  if (!isShellCmd) return []
  for (let j = i + 1; j < tokens.length; j += 1) {
    const arg = tokens[j].dequoted
    if (!arg) continue
    if (/^-[A-Za-z]*c$/.test(arg)) {
      const scriptTok = tokens[j + 1]
      if (!scriptTok) return []
      return [...new Set([scriptTok.dequoted, ...(scriptTok.braceBranches ?? [])].filter(Boolean))]
    }
    if (arg.startsWith('-')) continue
    break
  }
  return []
}

export function parseShellSegments(text, { dialect = 'posix', env = {} } = {}) {
  if (typeof text !== 'string' || text.trim() === '') return []
  const homeVal = typeof env.HOME === 'string' && env.HOME !== '' ? env.HOME : homedir()
  const dshVal = typeof env.DSH_HOME === 'string' && env.DSH_HOME !== '' ? env.DSH_HOME : dshHomeOf(process.env.DSH_HOME)
  let preExpanded = text
    .replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, homeVal)
    .replace(/\$\{DSH_HOME\}|\$DSH_HOME(?![A-Za-z0-9_])/g, dshVal)
  if (dialect === 'pwsh') {
    preExpanded = preExpanded
      .replace(/\$env:HOME\b/gi, homeVal)
      .replace(/\$env:DSH_HOME\b/gi, dshVal)
  }

  const rawSegments = []
  let tokens = []
  let redirects = []
  let bufDequoted = ''
  let bufRaw = ''
  let unquotedBraces = new Set()
  let expandableDollars = new Set()
  let braceKinds = []
  let inWord = false
  let quote = null
  let pendingRedirect = false

  const pushWord = () => {
    if (!inWord) return
    const entry = {
      dequoted: bufDequoted,
      rawPreserved: bufRaw,
      unquotedBraces,
      expandableDollars,
    }
    tokens.push(entry)
    if (pendingRedirect) {
      redirects.push(entry)
      pendingRedirect = false
    }
    bufDequoted = ''
    bufRaw = ''
    unquotedBraces = new Set()
    expandableDollars = new Set()
    braceKinds = []
    inWord = false
  }

  const pushSegment = () => {
    pushWord()
    if (tokens.length > 0 || redirects.length > 0) {
      rawSegments.push({ tokens, redirects })
    }
    tokens = []
    redirects = []
    pendingRedirect = false
  }

  for (let i = 0; i < preExpanded.length; i += 1) {
    const ch = preExpanded[i]
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        bufDequoted += ch
        bufRaw += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
        continue
      }
      if (dialect === 'posix' && ch === '\\' && i + 1 < preExpanded.length) {
        const next = preExpanded[i + 1]
        if ('"\\$`\n'.includes(next)) {
          bufDequoted += next === '\n' ? '' : next
          bufRaw += ch + next
          i += 1
          continue
        }
      }
      if (dialect === 'pwsh' && ch === '`' && i + 1 < preExpanded.length) {
        const next = preExpanded[i + 1]
        bufDequoted += next
        bufRaw += ch + next
        i += 1
        continue
      }
      if (ch === '$') {
        expandableDollars.add(bufDequoted.length)
      }
      bufDequoted += ch
      bufRaw += ch
      continue
    }

    if (dialect === 'posix' && ch === '$' && preExpanded[i + 1] === "'") {
      inWord = true
      const decoded = decodeAnsiCSequence(preExpanded, i + 2)
      bufDequoted += decoded.dequoted
      bufRaw += decoded.rawPreserved
      i = decoded.nextIndex
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      inWord = true
      continue
    }
    if (dialect === 'posix' && ch === '\\' && i + 1 < preExpanded.length) {
      const next = preExpanded[i + 1]
      inWord = true
      if (next !== '\n') {
        bufDequoted += next
        bufRaw += ch + next
      }
      i += 1
      continue
    }
    if (dialect === 'pwsh' && ch === '`' && i + 1 < preExpanded.length) {
      const next = preExpanded[i + 1]
      inWord = true
      bufDequoted += next
      bufRaw += ch + next
      i += 1
      continue
    }
    if (ch === ';' || ch === '\n' || ch === '\r' || ch === '(' || ch === ')') {
      pushSegment()
      continue
    }
    if (dialect === 'posix' && ch === '`') {
      pushSegment()
      continue
    }
    if (ch === '$' && preExpanded[i + 1] === '(') {
      pushSegment()
      i += 1
      continue
    }
    if (dialect === 'posix' && ch === '$' && preExpanded[i + 1] === '{') {
      inWord = true
      braceKinds.push('param')
      expandableDollars.add(bufDequoted.length)
      bufDequoted += '${'
      bufRaw += '${'
      i += 1
      continue
    }
    if (ch === '&' || ch === '|') {
      const next = preExpanded[i + 1]
      if (next === ch || (ch === '|' && next === '&')) i += 1
      pushSegment()
      continue
    }
    if (ch === '>' || ch === '<') {
      pushWord()
      if (preExpanded[i + 1] === ch) i += 1
      pendingRedirect = true
      continue
    }
    if (ch === ' ' || ch === '\t') {
      pushWord()
      continue
    }
    inWord = true
    if (ch === '$') {
      expandableDollars.add(bufDequoted.length)
    }
    if (dialect === 'posix') {
      if (ch === '{') {
        braceKinds.push('brace')
        unquotedBraces.add(bufDequoted.length)
      } else if (ch === ',' && braceKinds.at(-1) === 'brace') {
        unquotedBraces.add(bufDequoted.length)
      } else if (ch === '}' && braceKinds.length > 0) {
        const kind = braceKinds.pop()
        if (kind === 'brace') {
          unquotedBraces.add(bufDequoted.length)
        }
      }
    }
    bufDequoted += ch
    bufRaw += ch
  }
  pushSegment()

  const vars = new Map()
  vars.set('HOME', homeVal)
  vars.set('DSH_HOME', dshVal)
  for (const [k, v] of Object.entries(env)) {
    if (SHELL_VAR_NAME_RE.test(k) && typeof v === 'string' && vars.size < 64) {
      vars.set(k, v.slice(0, 4096))
    }
  }

  const expandToken = (tok, { updateVars = false } = {}) => {
    const allowDollarExpand = tok.expandableDollars?.size > 0
    const rawBranches = dialect === 'posix' && tok.unquotedBraces?.size > 0
      ? expandBraceAlternations(tok.dequoted, {
        unquotedMask: tok.unquotedBraces,
        requireComma: true,
        allowSequence: true,
      })
      : [tok.dequoted]

    const primaryRes = allowDollarExpand
      ? expandParamString(tok.dequoted, { vars, dialect, updateVars: false })
      : { primary: tok.dequoted, variants: [tok.dequoted] }
    const dequoted = primaryRes.primary

    const rawPreserved = allowDollarExpand
      ? expandParamString(tok.rawPreserved, { vars, dialect, updateVars: false }).primary
      : tok.rawPreserved

    const branchSet = new Set([dequoted])
    for (const pv of primaryRes.variants) {
      branchSet.add(pv)
    }
    for (let idx = 0; idx < rawBranches.length; idx += 1) {
      const branch = rawBranches[idx]
      if (allowDollarExpand) {
        const res = expandParamString(branch, {
          vars,
          dialect,
          updateVars: updateVars && idx === 0,
        })
        branchSet.add(res.primary)
        for (const v of res.variants) {
          branchSet.add(v)
          if (branchSet.size >= 64) break
        }
      } else {
        branchSet.add(branch)
      }
      if (branchSet.size >= 64) break
    }
    return {
      dequoted,
      rawPreserved,
      braceBranches: [...branchSet].slice(0, 64),
    }
  }

  const expandedSegments = []
  for (const seg of rawSegments) {
    const outTokens = []
    let seenCommand = false
    for (let idx = 0; idx < seg.tokens.length; idx += 1) {
      const tok = seg.tokens[idx]
      const expandedTok = expandToken(tok, { updateVars: true })
      outTokens.push(expandedTok)

      const lower = expandedTok.dequoted.toLowerCase()
      if (!seenCommand && SHELL_ASSIGN_PREFIXES.has(lower)) {
        continue
      }
      if (
        dialect === 'pwsh'
        && !seenCommand
        && seg.tokens[idx + 1]?.dequoted === '='
        && seg.tokens[idx + 2]
      ) {
        const pwshVar = PWSH_VAR_TOKEN_RE.exec(tok.dequoted)?.[1]
        if (pwshVar && (vars.size < 64 || vars.has(pwshVar))) {
          const rhsVal = expandParamString(seg.tokens[idx + 2].dequoted, { vars, dialect, updateVars: false }).primary
          vars.set(pwshVar, rhsVal.slice(0, 4096))
        }
        continue
      }
      if (!seenCommand) {
        const assignMatch = SHELL_ASSIGN_RE.exec(expandedTok.dequoted)
        if (assignMatch) {
          const [, varName, rhs] = assignMatch
          if (vars.size < 64 || vars.has(varName)) {
            vars.set(varName, rhs.slice(0, 4096))
          }
          continue
        }
        seenCommand = true
      }
    }
    const outRedirects = seg.redirects.map(r => expandToken(r, { updateVars: false }))
    expandedSegments.push({ tokens: outTokens, redirects: outRedirects })
  }
  return expandedSegments
}

export function isCdCommandName(cmd, dialect = 'posix') {
  if (!cmd) return false
  if (cmd === 'cd' || cmd === 'pushd' || cmd === 'chdir') return true
  if (dialect === 'pwsh') {
    const low = cmd.toLowerCase()
    return low === 'set-location' || low === 'sl'
  }
  return false
}

export function extractCdTargetFromSegment(tokens, dialect = 'posix') {
  if (!Array.isArray(tokens) || tokens.length === 0) return undefined
  let i = 0
  while (i < tokens.length) {
    const val = tokens[i].dequoted
    if (SHELL_ASSIGN_RE.test(val) || SHELL_ASSIGN_PREFIXES.has(val.toLowerCase()) || SHELL_COMMAND_PREFIXES.has(val.toLowerCase())) {
      i += 1
      continue
    }
    break
  }
  if (i >= tokens.length) return undefined
  const cmdCandidates = [tokens[i].dequoted, ...(tokens[i].braceBranches ?? [])].filter(Boolean)
  if (!cmdCandidates.some(cmd => isCdCommandName(cmd, dialect))) return undefined
  for (let j = i + 1; j < tokens.length; j += 1) {
    const arg = tokens[j].dequoted
    if (!arg) continue
    if (arg === '--') {
      return tokens[j + 1] ?? { dequoted: '~', rawPreserved: '~' }
    }
    if (arg === '-') return tokens[j]
    if (arg.startsWith('-')) continue
    return tokens[j]
  }
  return { dequoted: '~', rawPreserved: '~' }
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
      const resolved = base ? resolve(base, expanded) : resolve(expanded)
      const key = foldPath(resolved)
      let variants
      if (memo?.has(key)) {
        variants = await memo.get(key)
      } else {
        const compute = (async () => {
          const canonical = await realBeyond(resolved)
          return [...new Set([resolved, canonical])]
        })()
        if (memo) {
          memo.set(key, compute)
          compute.catch(() => memo.delete(key))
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

  async function collectNestedSymlinks(rootDir, { maxDepth = 4, maxEntries = 256, memo } = {}) {
    if (!rootDir) return []
    const key = `nestedSymlinks:${foldPath(rootDir)}:${maxDepth}:${maxEntries}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      const symlinks = []
      const queue = [{ dir: rootDir, depth: 0 }]
      const visitedDirs = new Set([foldPath(rootDir)])
      let entriesVisited = 0
      while (queue.length > 0 && entriesVisited < maxEntries) {
        const { dir, depth } = queue.shift()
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
          entriesVisited += 1
          const fullPath = join(dir, entry.name)
          if (entry.isSymbolicLink()) {
            symlinks.push({
              name: entry.name,
              foldedName: foldPath(entry.name),
              fullPath,
              relPath: relative(rootDir, fullPath).replace(/\\/g, '/'),
            })
          } else if (entry.isDirectory() && depth + 1 < maxDepth) {
            const foldedDir = foldPath(fullPath)
            if (!visitedDirs.has(foldedDir)) {
              visitedDirs.add(foldedDir)
              queue.push({ dir: fullPath, depth: depth + 1 })
            }
          }
          if (entriesVisited >= maxEntries) break
        }
      }
      return symlinks
    })()
    if (memo) {
      memo.set(key, promise)
      promise.catch(() => memo.delete(key))
    }
    return promise
  }

  async function ownerInText(text, { self, base, memo, dialect = 'posix', depth = 0 } = {}) {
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

    const roots = rootsList()
    const homeVal = homedir()
    const dshVal = roots[0] ?? dshHomeOf(process.env.DSH_HOME)
    const segments = parseShellSegments(text, {
      dialect,
      env: { HOME: homeVal, DSH_HOME: dshVal },
    })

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
      const baseResolved = checkBase ? await realBeyond(checkBase).catch(() => resolve(checkBase)) : undefined
      const symMap = checkBase ? await symlinkMapInBase(checkBase, memo) : new Map()
      const symSet = new Set(symMap.keys())
      const symNames = [...symMap.values()]
      const baseHasProtectedChild = Boolean(baseResolved && protectedEntries.some(entry =>
        regionsOf(entry).some(r => within(r, baseResolved)),
      ))
      const info = { symSet, symNames, baseHasProtectedChild }
      baseInfoCache.set(key, info)
      return info
    }

    let curBases = base ? [base] : []
    let prevBases = base ? [base] : []
    const dedupeBases = (list) => {
      const seen = new Set()
      const out = []
      for (const item of list) {
        if (!item) continue
        const key = foldPath(item)
        if (!seen.has(key)) {
          seen.add(key)
          out.push(item)
          if (out.length >= 16) break
        }
      }
      return out
    }

    const hasCmdSubst = dialect === 'posix' && (text.includes('$(') || text.includes('`'))
    if (hasCmdSubst) {
      for (const subScript of extractCommandSubstitutionScripts(text)) {
        const hit = await ownerInText(subScript, { self, base, memo, dialect: 'posix', depth: depth + 1 })
        if (hit) return hit
      }
    }

    for (const seg of segments) {
      const mergedBases = dedupeBases([...curBases, base])
      const checkBases = mergedBases.length > 0 ? mergedBases : [undefined]

      for (const subScript of extractSubshellScriptsFromSegment(seg, dialect)) {
        for (const checkBase of checkBases) {
          const hit = await ownerInText(subScript, { self, base: checkBase, memo, dialect: 'posix', depth: depth + 1 })
          if (hit) return hit
        }
      }

      const cdTarget = extractCdTargetFromSegment(seg.tokens, dialect)
      if (cdTarget) {
        const cdBranches = Array.isArray(cdTarget.braceBranches) && cdTarget.braceBranches.length > 0
          ? cdTarget.braceBranches
          : [cdTarget.dequoted]
        const rawTargets = cdTarget.dequoted === '-'
          ? (prevBases.length > 0 ? prevBases : curBases)
          : [...cdBranches, cdTarget.dequoted, cdTarget.rawPreserved].filter(Boolean)
        for (const rawT of [...new Set(rawTargets)]) {
          const targetVal = rawT === '~' ? homeVal : rawT
          for (const variant of normalizeSlashAndDrive(targetVal)) {
            for (const checkBase of checkBases) {
              const { symSet, baseHasProtectedChild } = await getBaseInfo(checkBase)
              const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, true)
              if (hit) return hit
            }
          }
        }
        if (cdTarget.dequoted === '-') {
          const swap = curBases
          curBases = prevBases
          prevBases = swap
        } else {
          const nextBases = []
          const activeCur = curBases.length > 0 ? curBases : [undefined]
          for (const branch of cdBranches) {
            if (!branch) continue
            const targetVal = branch === '~' ? homeVal : branch
            for (const curB of activeCur) {
              const nextDir = curB ? resolve(curB, expandHome(targetVal)) : resolve(expandHome(targetVal))
              const nextCanon = await realBeyond(nextDir).catch(() => nextDir)
              nextBases.push(nextCanon)
              if (nextBases.length >= 16) break
            }
            if (nextBases.length >= 16) break
          }
          if (nextBases.length > 0) {
            prevBases = curBases
            curBases = dedupeBases(nextBases)
          }
        }
      }

      const candSet = new Set()
      for (const tok of [...seg.tokens, ...seg.redirects]) {
        const forms = [...new Set([...(tok.braceBranches ?? []), tok.dequoted, tok.rawPreserved])]
        for (const form of forms) {
          if (!form) continue
          if (dialect === 'posix' && (form.includes('$(') || form.includes('`'))) {
            for (const subScript of extractCommandSubstitutionScripts(form)) {
              for (const checkBase of checkBases) {
                const hit = await ownerInText(subScript, { self, base: checkBase, memo, dialect: 'posix', depth: depth + 1 })
                if (hit) return hit
              }
            }
          }
          candSet.add(form)
          const stripped = form.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
          if (stripped) candSet.add(stripped)
          const eq = stripped.indexOf('=')
          if (eq > 0 && eq < stripped.length - 1) {
            candSet.add(stripped.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, ''))
          }
          for (const sub of form.matchAll(/(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><(),{}\[\]]+)+/g)) {
            if (sub[0]) candSet.add(sub[0])
          }
        }
      }

      for (const cand of candSet) {
        const unescaped = cand.trim()
        if (!unescaped) continue
        const hasUnexpandedBraces = unescaped.includes('{') && unescaped.includes('}')
        const unexpandedLooksPath = hasUnexpandedBraces && (
          unescaped.includes('/') || unescaped.includes('\\') || unescaped.startsWith('.') || unescaped.startsWith('~')
        )
        for (const variant of normalizeSlashAndDrive(unescaped)) {
          for (const checkBase of checkBases) {
            const { symSet, symNames, baseHasProtectedChild } = await getBaseInfo(checkBase)
            const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, false)
            if (hit) return hit
            if (unexpandedLooksPath) {
              const firstBrace = variant.indexOf('{')
              const lastBrace = variant.lastIndexOf('}')
              const pre = firstBrace > 0 ? variant.slice(0, firstBrace) : ''
              const suf = lastBrace !== -1 && lastBrace + 1 < variant.length ? variant.slice(lastBrace + 1) : ''
              const extraParts = [
                pre,
                suf.replace(/^[\\/]+/, ''),
                ...variant.split(/[{} ,]+/),
              ].filter(Boolean)
              for (const piece of extraParts) {
                const pieceHit = await matchProtectedCandidate(piece, checkBase, symSet, baseHasProtectedChild, false)
                if (pieceHit) return pieceHit
              }
              const nestedSyms = checkBase
                ? await collectNestedSymlinks(checkBase, { maxDepth: 4, maxEntries: 256, memo })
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
            if (hasCmdSubst && checkBase) {
              const nestedSyms = await collectNestedSymlinks(checkBase, { maxDepth: 4, maxEntries: 256, memo })
              const pathParts = variant.split(/[\\/]+/).filter(Boolean)
              for (const sym of nestedSyms) {
                if (pathParts.some(part => foldPath(part) === sym.foldedName)) {
                  const symHit = await ownerOfPath(sym.fullPath, { self, search: true, base: checkBase, memo })
                  if (symHit) return symHit
                }
              }
              if (variant.startsWith('/')) {
                const strippedLead = variant.replace(/^\/+/, '')
                if (strippedLead) {
                  const relHit = await ownerOfPath(strippedLead, { self, search: true, base: checkBase, memo })
                  if (relHit) return relHit
                  const parentBase = resolve(checkBase, '..')
                  if (parentBase && parentBase !== checkBase) {
                    const parentHit = await ownerOfPath(strippedLead, { self, search: true, base: parentBase, memo })
                    if (parentHit) return parentHit
                  }
                }
              }
            }
          }
        }
      }
    }

    const expandedText = text
      .replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, homeVal)
      .replace(/\$\{DSH_HOME\}|\$DSH_HOME(?![A-Za-z0-9_])/g, dshVal)
    const { symSet: baseSymlinks, baseHasProtectedChild } = await getBaseInfo(base)
    for (const match of expandedText.matchAll(/(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><(),{}\[\]]+)+/g)) {
      if (!match[0]) continue
      for (const variant of normalizeSlashAndDrive(match[0])) {
        const hit = await matchProtectedCandidate(variant, base, baseSymlinks, baseHasProtectedChild, false)
        if (hit) return hit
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
