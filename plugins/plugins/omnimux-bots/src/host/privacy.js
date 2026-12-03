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

export function expandBraceAlternations(token, {
  maxBranches = 64,
  maxDepth = 4,
  unquotedMask,
  requireComma = false,
} = {}) {
  if (typeof token !== 'string' || token.trim() === '') return []
  if (!token.includes('{')) return [token]

  const initialMask = unquotedMask
    ? Array.from(token, (_, i) => (unquotedMask instanceof Set ? unquotedMask.has(i) : Boolean(unquotedMask[i])))
    : null
  if (initialMask && !initialMask.some(Boolean)) return [token]

  const findInnermostBraceSpan = (str, mask) => {
    const stack = []
    for (let i = 0; i < str.length; i += 1) {
      if (mask && !mask[i]) continue
      const ch = str[i]
      if (ch === '{') {
        stack.push({ start: i, commas: [] })
      } else if (ch === ',') {
        if (stack.length > 0) stack[stack.length - 1].commas.push(i)
      } else if (ch === '}') {
        if (stack.length > 0) {
          const top = stack.pop()
          if (!requireComma || top.commas.length > 0) {
            return { start: top.start, end: i, commas: top.commas }
          }
        }
      }
    }
    return null
  }

  let current = [{ str: token, mask: initialMask }]
  let overflowed = false

  for (let depth = 0; depth < maxDepth; depth += 1) {
    let expandedAny = false
    const next = []
    for (const item of current) {
      const span = findInnermostBraceSpan(item.str, item.mask)
      if (!span) {
        next.push(item)
        continue
      }
      expandedAny = true
      const prefixStr = item.str.slice(0, span.start)
      const prefixMask = item.mask ? item.mask.slice(0, span.start) : null
      const suffixStr = item.str.slice(span.end + 1)
      const suffixMask = item.mask ? item.mask.slice(span.end + 1) : null
      const boundaries = [span.start, ...span.commas, span.end]
      for (let idx = 0; idx < boundaries.length - 1; idx += 1) {
        if (next.length >= maxBranches) {
          overflowed = true
          break
        }
        const optStart = boundaries[idx] + 1
        const optEnd = boundaries[idx + 1]
        const optStr = item.str.slice(optStart, optEnd)
        const optMask = item.mask ? item.mask.slice(optStart, optEnd) : null
        next.push({
          str: `${prefixStr}${optStr}${suffixStr}`,
          mask: item.mask ? [...prefixMask, ...optMask, ...suffixMask] : null,
        })
      }
      if (overflowed) break
    }
    current = next
    if (overflowed || !expandedAny) break
  }

  const hasRemaining = current.some(item => findInnermostBraceSpan(item.str, item.mask) !== null)
  if (overflowed || hasRemaining) {
    const fallback = new Set(current.map(c => c.str))
    for (const part of token.split(/[{}]/)) {
      for (const piece of part.split(',')) {
        const trimmed = piece.trim()
        if (trimmed && fallback.size < maxBranches) fallback.add(trimmed)
      }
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
    }
    tokens.push(entry)
    if (pendingRedirect) {
      redirects.push(entry)
      pendingRedirect = false
    }
    bufDequoted = ''
    bufRaw = ''
    unquotedBraces = new Set()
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

  const expandVars = (str) => {
    let out = str
    for (let pass = 0; pass < 2; pass += 1) {
      const replaced = out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (full, br, bare) => {
        const key = br ?? bare
        return vars.has(key) ? vars.get(key) : full
      })
      if (replaced === out) break
      out = replaced
    }
    return out
  }

  const expandTokenBraces = (tok) => {
    const rawBranches = dialect === 'posix' && tok.unquotedBraces?.size > 0
      ? expandBraceAlternations(tok.dequoted, { unquotedMask: tok.unquotedBraces, requireComma: true })
      : [tok.dequoted]
    const expanded = []
    for (const branch of rawBranches) {
      expanded.push(expandVars(branch))
    }
    return [...new Set(expanded)]
  }

  const expandedSegments = []
  for (const seg of rawSegments) {
    const outTokens = []
    let seenCommand = false
    for (let idx = 0; idx < seg.tokens.length; idx += 1) {
      const tok = seg.tokens[idx]
      const dequoted = expandVars(tok.dequoted)
      const rawPreserved = expandVars(tok.rawPreserved)
      const braceBranches = expandTokenBraces(tok)
      outTokens.push({ dequoted, rawPreserved, braceBranches })

      const lower = dequoted.toLowerCase()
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
          vars.set(pwshVar, expandVars(seg.tokens[idx + 2].dequoted).slice(0, 4096))
        }
        continue
      }
      if (!seenCommand) {
        const assignMatch = SHELL_ASSIGN_RE.exec(dequoted)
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
    const outRedirects = seg.redirects.map(r => ({
      dequoted: expandVars(r.dequoted),
      rawPreserved: expandVars(r.rawPreserved),
      braceBranches: expandTokenBraces(r),
    }))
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
  if (i >= tokens.length || !isCdCommandName(tokens[i].dequoted, dialect)) return undefined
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

  async function ownerInText(text, { self, base, memo, dialect = 'posix' } = {}) {
    if (typeof text !== 'string' || text.trim() === '') return undefined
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
      const symSet = checkBase ? await symlinksInBase(checkBase, memo) : new Set()
      const baseHasProtectedChild = Boolean(baseResolved && protectedEntries.some(entry =>
        regionsOf(entry).some(r => within(r, baseResolved)),
      ))
      const info = { symSet, baseHasProtectedChild }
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

    for (const seg of segments) {
      const mergedBases = dedupeBases([...curBases, base])
      const checkBases = mergedBases.length > 0 ? mergedBases : [undefined]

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
        for (const variant of normalizeSlashAndDrive(unescaped)) {
          for (const checkBase of checkBases) {
            const { symSet, baseHasProtectedChild } = await getBaseInfo(checkBase)
            const hit = await matchProtectedCandidate(variant, checkBase, symSet, baseHasProtectedChild, false)
            if (hit) return hit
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
