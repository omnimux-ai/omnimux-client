import { createHash } from 'node:crypto'
import { lstat, readdir, readlink, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse as parsePath, resolve } from 'node:path'
import { dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import {
  applySegmentAssignmentsToVars,
  assertSafeShellInputText,
  expandBraceAlternationsWithMeta,
  expandParamString,
  expandShellTilde,
  extractAttachedOptionPathTails,
  extractCdActionFromSegment,
  extractCommandSubstitutionScripts,
  extractSubshellScriptsFromSegment,
  findInteractiveHistexpandReason,
  getSegmentAttachedPathArgSpecs,
  isAssignPartUnquotedTilde,
  isFormUnquotedTilde,
  normalizeCodeExpressions,
  parseSequenceBody,
  parseShellSegments,
  safeAccessibleDir,
  splitPosixCellsWithIfs,
} from './privacy.js'
import { BotError } from './state.js'

const foldPath = p => (process.platform === 'linux' ? String(p ?? '') : String(p ?? '').toLowerCase())

const READ_FILE_ARGS = Object.freeze({
  read: args => [args?.file_path],
  read_image: args => [args?.file_path],
  read_document: args => [args?.path, args?.file_path, args?.input],
  office_render: args => [args?.input],
  office_convert: args => [args?.input],
  office_recalculate: args => [args?.input],
  lsp: args => [args?.file_path],
})

const BENIGN_DEV_PATHS = new Set(['/dev/null', '/dev/stdin', '/dev/stdout', '/dev/stderr'])
const BENIGN_BIN_PREFIXES = ['/bin/', '/usr/bin/', '/sbin/', '/usr/sbin/']
const PATCH_HEADER_RE = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
}

function sha256Hex(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

function extractPatchTargets(input) {
  if (typeof input !== 'string' || input.trim() === '') return []
  const targets = new Set()
  PATCH_HEADER_RE.lastIndex = 0
  let match
  while ((match = PATCH_HEADER_RE.exec(input)) !== null) {
    const p = match[1]?.trim()
    if (p) targets.add(p)
  }
  return [...targets]
}

function extractStringLiterals(code) {
  const out = []
  if (typeof code !== 'string' || code === '') return out
  for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|`([^`]*)`/g)) {
    const text = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1').trim()
    if (text) out.push(text)
  }
  return out
}

function isUrl(token) {
  return /^https?:\/\//i.test(token)
}

function isBenignReadOnlySystemPath(absPath) {
  if (BENIGN_DEV_PATHS.has(absPath)) return true
  return BENIGN_BIN_PREFIXES.some(prefix => absPath.startsWith(prefix))
}

function extractCommandPaths(command, { isCode = false, dialect = 'posix', depth = 0, dshHome, initialVars } = {}) {
  if (typeof command !== 'string' || command.trim() === '' || depth > 4) return []
  const home = homedir()
  let expanded = command.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home)
  if (typeof dshHome === 'string' && dshHome !== '') {
    expanded = expanded.replace(/\$\{DSH_HOME\}|\$DSH_HOME(?![A-Za-z0-9_])/g, dshHome)
  }
  const rawTokens = new Set()
  const forcedCdTargets = new Set()

  if (isCode) {
    for (const lit of extractStringLiterals(expanded)) {
      rawTokens.add(lit)
    }
    const normalized = normalizeCodeExpressions(expanded)
    if (normalized !== expanded) {
      for (const lit of extractStringLiterals(normalized)) {
        rawTokens.add(lit)
      }
    }
  } else {
    const env = { HOME: home, ...(typeof dshHome === 'string' && dshHome !== '' ? { DSH_HOME: dshHome } : {}) }
    const segments = parseShellSegments(command, { dialect, env, initialVars })
    let virtualRels = ['']
    let prevVirtualRels = ['']
    const relFrameStack = []
    const isAnchored = p => p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p)
    const applyVirtualBase = (tok, vRel) => {
      if (!vRel || isAnchored(tok)) return tok
      return isAnchored(vRel) ? resolve(vRel, expandHome(tok)) : join(vRel, tok)
    }
    const dedupeRels = list => [...new Set(list)].slice(0, 32)

    if (dialect === 'posix' || dialect === 'pwsh') {
      for (const subScript of extractCommandSubstitutionScripts(command)) {
        for (const subPath of extractCommandPaths(subScript, { dialect, depth: depth + 1, dshHome })) {
          rawTokens.add(subPath)
        }
      }
    }

    for (const seg of segments) {
      const enterCount = Number(seg.subshellEnterCount ?? 0) || 0
      for (let eIdx = 0; eIdx < enterCount; eIdx += 1) {
        relFrameStack.push({ virtualRels: [...virtualRels], prevVirtualRels: [...prevVirtualRels] })
      }
      for (const subScript of extractSubshellScriptsFromSegment(seg, dialect)) {
        for (const subPath of extractCommandPaths(subScript, { dialect, depth: depth + 1, dshHome })) {
          rawTokens.add(subPath)
          for (const vRel of virtualRels) {
            rawTokens.add(applyVirtualBase(subPath, vRel))
          }
        }
      }

      const cdAction = extractCdActionFromSegment(seg, dialect)
      if (cdAction) {
        const isUnquotedHomeFallbackBranch = (branch) => (
          dialect === 'posix'
          && cdAction.kind === 'cd'
          && (branch === '' || /^\s+$/.test(branch))
          && (cdAction.targetTok?.hasUnquotedDollar || !cdAction.targetTok?.hasQuotesOrEscapes)
        )
        const cdIfsWords = dialect === 'posix' && cdAction.targetTok?.hasUnquotedDollar
          ? (cdAction.targetTok.ifsWords ?? [])
          : []
        const cdBranchList = cdAction.targetTok
          ? [...new Set([...cdAction.branches, ...(cdAction.targetTok.braceBranches ?? []), ...cdIfsWords])]
          : []
        const hasEmptyCdIfs = dialect === 'posix'
          && cdAction.kind === 'cd'
          && cdAction.targetTok?.hasUnquotedDollar
          && (cdAction.targetTok.ifsWordLists ?? []).some(wl => wl.length === 0)
        const hasHomeFallbackBranch = hasEmptyCdIfs || cdBranchList.some(isUnquotedHomeFallbackBranch)
        const rawForms = cdAction.isDash
          ? prevVirtualRels
          : [
            ...cdAction.branches,
            ...cdIfsWords,
            cdAction.targetTok?.dequoted,
            cdAction.targetTok?.rawPreserved,
            ...(hasHomeFallbackBranch ? [home] : []),
          ]
        for (const form of [...new Set(rawForms)]) {
          if (!form || form === '-') continue
          const allowCdTilde = !cdAction.isDash && cdAction.kind !== 'popd' && isFormUnquotedTilde(cdAction.targetTok, form)
          const targetPaths = allowCdTilde
            ? expandShellTilde(form, { allowTilde: true, home, curDirs: virtualRels, prevDirs: prevVirtualRels })
            : [(!cdAction.isDash && cdAction.kind !== 'popd' && form.startsWith('~')) ? `./${form}` : form]
          for (const targetPath of targetPaths) {
            forcedCdTargets.add(targetPath)
            for (const vRel of virtualRels) {
              forcedCdTargets.add(applyVirtualBase(targetPath, vRel))
            }
          }
        }
        if (cdAction.isBuiltinOrBare && !cdAction.hasInvalidFlag && !cdAction.hasExtraArgs && !cdAction.noCdFlag) {
          if (cdAction.isDash) {
            const nextUnion = dedupeRels([...virtualRels, ...prevVirtualRels])
            prevVirtualRels = dedupeRels([...prevVirtualRels, ...virtualRels])
            virtualRels = nextUnion
          } else if (cdAction.kind !== 'popd' && !cdAction.isStackOp && !cdAction.isSwap) {
            const nextRels = []
            for (const cdRaw of cdBranchList) {
              const isHomeFallback = isUnquotedHomeFallbackBranch(cdRaw)
              if ((!cdRaw && !isHomeFallback) || cdRaw === '-') continue
              const allowCdTilde = !isHomeFallback && isFormUnquotedTilde(cdAction.targetTok, cdRaw)
              const expandedCds = isHomeFallback
                ? [home]
                : (allowCdTilde
                  ? expandShellTilde(cdRaw, { allowTilde: true, home, curDirs: virtualRels, prevDirs: prevVirtualRels })
                  : [cdRaw.startsWith('~') ? `./${cdRaw}` : cdRaw])
              for (const expCd of expandedCds) {
                if (isAnchored(expCd)) {
                  nextRels.push(expCd)
                } else {
                  for (const vRel of virtualRels) {
                    nextRels.push(vRel ? (isAnchored(vRel) ? resolve(vRel, expCd) : join(vRel, expCd)) : expCd)
                  }
                }
              }
            }
            if (nextRels.length > 0) {
              prevVirtualRels = dedupeRels([...prevVirtualRels, ...virtualRels])
              virtualRels = dedupeRels([...virtualRels, ...nextRels])
            }
          }
        }
      }

      const segAttachedSpecs = getSegmentAttachedPathArgSpecs(seg, dialect)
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
        const forms = [...new Set([
          ...(tok.braceBranches ?? []),
          ...(dialect === 'posix' && tok.hasUnquotedDollar ? (tok.ifsWords ?? []) : []),
          tok.dequoted,
          tok.rawPreserved,
        ])]
        for (const form of forms) {
          if (!form) continue
          if ((dialect === 'posix' || dialect === 'pwsh') && (form.includes('$(') || form.includes('`'))) {
            for (const subScript of extractCommandSubstitutionScripts(form)) {
              for (const subPath of extractCommandPaths(subScript, { dialect, depth: depth + 1, dshHome })) {
                rawTokens.add(subPath)
                for (const vRel of virtualRels) {
                  rawTokens.add(applyVirtualBase(subPath, vRel))
                }
              }
            }
          }
          const cleaned = form.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
          if (!cleaned) continue
          const allowFormTilde = isFormUnquotedTilde(tok, form) || isFormUnquotedTilde(tok, cleaned)
          const expandedCleaned = allowFormTilde
            ? expandShellTilde(cleaned, { allowTilde: true, home, curDirs: virtualRels, prevDirs: prevVirtualRels })
            : [cleaned.startsWith('~') ? `./${cleaned}` : cleaned]
          for (const ec of expandedCleaned) {
            rawTokens.add(ec)
            for (const vRel of virtualRels) {
              rawTokens.add(applyVirtualBase(ec, vRel))
            }
          }
          for (const optSource of cleaned !== form ? [form, cleaned] : [cleaned]) {
            for (const optTail of extractAttachedOptionPathTails(optSource, {
              skipDeepLeadingSlash: true,
              argShortFlags: tokArgShort,
              pathArgShortFlags: tokPathArgShort,
            })) {
              const safeOptTail = optTail.startsWith('~') ? `./${optTail}` : optTail
              rawTokens.add(safeOptTail)
              for (const vRel of virtualRels) {
                rawTokens.add(applyVirtualBase(safeOptTail, vRel))
              }
            }
          }
          if (/[ \t\n]/.test(form) && (tok.hasUnquotedDollar || form !== tok.dequoted || cleaned.includes('='))) {
            for (const wsPart of form.split(/[ \t\n]+/)) {
              const wsClean = wsPart.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
              if (!wsClean || wsClean === cleaned) continue
              rawTokens.add(wsClean)
              for (const vRel of virtualRels) {
                rawTokens.add(applyVirtualBase(wsClean, vRel))
              }
            }
          }
          const eq = cleaned.indexOf('=')
          if (eq > 0 && eq < cleaned.length - 1) {
            const rhs = cleaned.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, '')
            if (rhs) {
              for (const part of rhs.split(':')) {
                if (!part) continue
                const expandedPart = isAssignPartUnquotedTilde(tok, part)
                  ? expandShellTilde(part, { allowTilde: true, home, curDirs: virtualRels, prevDirs: prevVirtualRels })
                  : [part.startsWith('~') ? `./${part}` : part]
                for (const ep of expandedPart) {
                  rawTokens.add(ep)
                  for (const vRel of virtualRels) {
                    rawTokens.add(applyVirtualBase(ep, vRel))
                  }
                }
              }
              const expandedRhs = isAssignPartUnquotedTilde(tok, rhs)
                ? expandShellTilde(rhs, { allowTilde: true, home, curDirs: virtualRels, prevDirs: prevVirtualRels })
                : [rhs.startsWith('~') ? `./${rhs}` : rhs]
              for (const er of expandedRhs) {
                rawTokens.add(er)
                for (const vRel of virtualRels) {
                  rawTokens.add(applyVirtualBase(er, vRel))
                }
              }
            }
          }
        }
      }
      const exitCount = Number(seg.subshellExitCount ?? 0) || 0
      for (let xIdx = 0; xIdx < exitCount; xIdx += 1) {
        const frame = relFrameStack.pop()
        if (frame) {
          virtualRels = frame.virtualRels
          prevVirtualRels = frame.prevVirtualRels
        }
      }
    }
    for (const lit of extractStringLiterals(expanded)) {
      rawTokens.add(lit)
    }
  }

  const paths = []
  for (const raw of rawTokens) {
    const tok = raw.replace(/^file:\/\//i, '').trim()
    if (!tok || isUrl(tok)) continue
    const looksLikePath = tok.startsWith('/')
      || tok.startsWith('~')
      || tok.startsWith('./')
      || tok.startsWith('../')
      || tok === '..'
      || tok.includes('/')
      || tok.includes('\\')
      || /^[A-Za-z]:[\\/]/.test(tok)
    if (looksLikePath) paths.push(tok)
  }
  for (const cdPath of forcedCdTargets) {
    const tok = cdPath.replace(/^file:\/\//i, '').trim()
    if (tok && !isUrl(tok)) paths.push(tok)
  }
  return [...new Set(paths)]
}

function findMatchingGlobBrace(seg, openIdx) {
  let depth = 1
  let inClass = false
  for (let i = openIdx + 1; i < seg.length; i += 1) {
    const ch = seg[i]
    if (ch === '\\' && i + 1 < seg.length) {
      i += 1
      continue
    }
    if (inClass) {
      if (ch === ']') inClass = false
      continue
    }
    if (ch === '[') {
      inClass = true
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

function splitTopLevelBraceParts(inner) {
  const parts = []
  let depth = 0
  let inClass = false
  let start = 0
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch === '\\' && i + 1 < inner.length) {
      i += 1
      continue
    }
    if (inClass) {
      if (ch === ']') inClass = false
      continue
    }
    if (ch === '[') {
      inClass = true
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}' && depth > 0) depth -= 1
    else if (ch === ',' && depth === 0) {
      parts.push(inner.slice(start, i))
      start = i + 1
    }
  }
  parts.push(inner.slice(start))
  return parts
}

function hasBraceSpanWithPathOrDotDot(pattern) {
  if (typeof pattern !== 'string' || !pattern.includes('{')) return false
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === '\\' && i + 1 < pattern.length) {
      i += 1
      continue
    }
    if (pattern[i] === '{') {
      const closeIdx = findMatchingGlobBrace(pattern, i)
      if (closeIdx === -1) return true
      const inner = pattern.slice(i + 1, closeIdx)
      if (inner.includes('/') || inner.includes('\\') || splitTopLevelBraceParts(inner).some(p => p === '..')) {
        return true
      }
      if (hasBraceSpanWithPathOrDotDot(inner)) return true
      i = closeIdx
    }
  }
  return false
}

function compileGlobSegmentBody(segment, allowBraces = true, braceDepth = 0) {
  if (braceDepth > 32) {
    throw new BotError('forbidden', 'Overly nested brace pattern near protected scope.')
  }
  let out = ''
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]
    if (ch === '*') {
      out += '.*'
    } else if (ch === '?') {
      out += '.'
    } else if (ch === '[') {
      let scanStart = i + 1
      if (scanStart < segment.length && (segment[scanStart] === '!' || segment[scanStart] === '^')) {
        scanStart += 1
      }
      if (scanStart < segment.length && segment[scanStart] === ']') {
        scanStart += 1
      }
      const closeIdx = segment.indexOf(']', scanStart)
      if (closeIdx > i + 1) {
        let inner = segment.slice(i + 1, closeIdx)
        let negated = false
        if (inner.startsWith('!') || inner.startsWith('^')) {
          negated = true
          inner = inner.slice(1)
        }
        inner = inner.replace(/\\/g, '\\\\')
        if (inner.startsWith(']')) {
          inner = `\\]${inner.slice(1)}`
        }
        out += `[${negated ? '^' : ''}${inner}]`
        i = closeIdx
      } else {
        out += '\\['
      }
    } else if (ch === '{' && allowBraces) {
      const closeIdx = findMatchingGlobBrace(segment, i)
      if (closeIdx > i + 1) {
        const inner = segment.slice(i + 1, closeIdx)
        const parts = splitTopLevelBraceParts(inner)
        if (parts.length > 1) {
          const compiled = parts.map(p => compileGlobSegmentBody(p, allowBraces, braceDepth + 1))
          out += `(?:${compiled.join('|')})`
          i = closeIdx
          continue
        }
        const seq = parseSequenceBody(inner, 64)
        if (seq) {
          if (seq.overflowed) {
            out += '.*'
          } else {
            const alts = seq.values.map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            out += `(?:${alts.join('|')})`
          }
          i = closeIdx
          continue
        }
      }
      out += '\\{'
    } else if ('\\^$.|+(){}'.includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  return out
}

function globSegmentToRegex(segment, { allowBraces = true, braceDepth = 0 } = {}) {
  const out = `^${compileGlobSegmentBody(segment, allowBraces, braceDepth)}$`
  try {
    return new RegExp(out, process.platform === 'linux' ? '' : 'i')
  } catch (err) {
    throw new BotError('forbidden', 'Unsafe or malformed glob pattern near protected scope.', { cause: err })
  }
}

async function safeStatDir(targetPath, warn) {
  try {
    const st = await stat(targetPath)
    return st.isDirectory()
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR' && err?.code !== 'ELOOP') {
      warn?.('omnimux-bots: stat failed in glob guard', err)
    }
    return false
  }
}

function staticPatternPrefix(pattern) {
  if (typeof pattern !== 'string' || pattern.trim() === '') return undefined
  const idx = pattern.search(/[*?[{]/)
  const raw = (idx === -1 ? pattern : pattern.slice(0, idx)).trim()
  if (!raw) return undefined
  return raw.endsWith('/') || raw.endsWith('\\') ? raw : (idx === -1 ? raw : dirname(raw))
}

async function captureLstatChain(absPath) {
  const { root } = parsePath(absPath)
  const rest = absPath.slice(root.length).split(/[\\/]+/).filter(Boolean)
  const prefixes = [root]
  let cur = root
  for (const seg of rest) {
    cur = resolve(cur, seg)
    prefixes.push(cur)
  }
  const chain = []
  for (const p of prefixes) {
    try {
      const st = await lstat(p)
      const type = st.isSymbolicLink()
        ? 'symlink'
        : st.isDirectory()
          ? 'dir'
          : st.isFile()
            ? 'file'
            : 'other'
      const linkTarget = type === 'symlink' ? await readlink(p).catch(() => null) : null
      chain.push({
        path: p,
        exists: true,
        type,
        dev: st.dev,
        ino: st.ino,
        mtimeMs: st.mtimeMs,
        size: st.size,
        linkTarget,
      })
    } catch {
      chain.push({ path: p, exists: false })
    }
  }
  return chain
}

function verifyLstatChain(preChain, postChain) {
  if (preChain.length !== postChain.length) return false
  const lastIdx = preChain.length - 1
  for (let i = 0; i < preChain.length; i += 1) {
    const pre = preChain[i]
    const post = postChain[i]
    if (pre.path !== post.path) return false
    if (pre.exists) {
      if (!post.exists) return false
      if (post.type !== pre.type || post.dev !== pre.dev || post.ino !== pre.ino) return false
      if (pre.type === 'symlink' && post.linkTarget !== pre.linkTarget) return false
      if (i === lastIdx && pre.type === 'file' && (post.mtimeMs !== pre.mtimeMs || post.size !== pre.size)) {
        return false
      }
    } else if (post.exists) {
      if (post.type === 'symlink') return false
      if (i === lastIdx || post.type !== 'dir') return false
    }
  }
  return true
}

function isApprovedOutcome(outcome) {
  return outcome === 'allowed-once' || outcome === 'allowed-always'
}

export function createCrossBoundaryGuard(ctx, {
  privacy,
  getState,
  botOf,
  resolveBotRef,
  pickRoom,
  ownerOf,
  getCoordDb,
  getTeamDir,
  resolveWorkspacePath,
  getWorkForSession,
  getLiveTurnInfo,
  resolveWork,
  needInputWorksFor,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  const terminalCwds = new Map()
  const terminalPrevCwds = new Map()
  const terminalDialects = new Map()
  const terminalPendingLines = new Map()
  const terminalVars = new Map()
  const terminalShellMeta = new Map()
  const MAX_TERMINAL_CWDS = 32

  function dedupeCwdList(items, limit = MAX_TERMINAL_CWDS + 1) {
    const seen = new Set()
    const out = []
    for (const item of items) {
      if (!item) continue
      const key = foldPath(item)
      if (!seen.has(key)) {
        seen.add(key)
        out.push(item)
        if (out.length >= limit) break
      }
    }
    return out
  }

  function defaultShellMeta() {
    return {
      subshellDepth: 0,
      controlDepth: 0,
      caseDepth: 0,
      braceGroupDepth: 0,
      cdShadowed: false,
      errexit: false,
      hasChangedDir: false,
      oldPwdMayBeUnset: false,
      dirStack: [],
    }
  }

  async function readDirEntries(dir, memo) {
    if (!dir) return []
    const key = `dirents:${process.platform === 'linux' ? dir : dir.toLowerCase()}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      try {
        return await readdir(dir, { withFileTypes: true })
      } catch (err) {
        if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
          warn?.('omnimux-bots: readdir failed in glob guard', err)
        }
        return []
      }
    })()
    if (memo) {
      memo.set(key, promise)
      promise.catch(() => memo.delete(key))
    }
    return promise
  }

  async function readDirEntriesStrict(dir, memo) {
    if (!dir) return { entries: [], denied: false }
    const key = `dirents-strict:${foldPath(dir)}`
    if (memo?.has(key)) return memo.get(key)
    const promise = (async () => {
      try {
        return { entries: await readdir(dir, { withFileTypes: true }), denied: false }
      } catch (err) {
        if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') {
          return { entries: [], denied: false }
        }
        warn?.('omnimux-bots: readdir failed in glob guard', err)
        return { entries: [], denied: true }
      }
    })()
    if (memo) {
      memo.set(key, promise)
      promise.then(undefined, () => {
        memo.delete(key)
      })
    }
    return promise
  }

  async function hasMatchingEntryInside(startDir, remainingSegments, { memo }) {
    if (!startDir || remainingSegments.length === 0) return true
    if (remainingSegments.some(s => s === '..')) return true
    const compiled = remainingSegments.map(seg => (
      seg === '**' || seg === '.' ? null : globSegmentToRegex(seg, { allowBraces: true })
    ))
    const maxDepth = 32
    const maxDirs = 1024
    const startReal = await realBeyond(startDir)
    const queue = [{ dir: startDir, realDir: startReal, remIdx: 0, depth: 0 }]
    const visited = new Set()
    let dirsVisited = 0

    while (queue.length > 0) {
      if (dirsVisited >= maxDirs) return true
      const { dir, realDir, remIdx, depth } = queue.shift()
      if (remIdx >= remainingSegments.length) return true
      const visitKey = `${foldPath(realDir)}::${remIdx}`
      if (visited.has(visitKey)) continue
      visited.add(visitKey)
      dirsVisited += 1

      const seg = remainingSegments[remIdx]
      if (seg === '.') {
        if (remIdx + 1 >= remainingSegments.length) return true
        queue.push({ dir, realDir, remIdx: remIdx + 1, depth })
        continue
      }
      if (seg === '**') {
        if (remIdx + 1 >= remainingSegments.length) return true
        queue.push({ dir, realDir, remIdx: remIdx + 1, depth })
        const { entries, denied } = await readDirEntriesStrict(dir, memo)
        if (denied) return true
        for (const entry of entries) {
          const fullPath = join(dir, entry.name)
          if (entry.isDirectory() || (entry.isSymbolicLink() && await safeStatDir(fullPath, warn))) {
            if (depth + 1 > maxDepth) return true
            const childReal = entry.isSymbolicLink() ? await realBeyond(fullPath) : join(realDir, entry.name)
            queue.push({ dir: fullPath, realDir: childReal, remIdx, depth: depth + 1 })
          }
        }
        continue
      }

      const segRegex = compiled[remIdx]
      const { entries, denied } = await readDirEntriesStrict(dir, memo)
      if (denied) return true
      for (const entry of entries) {
        const fullPath = join(dir, entry.name)
        const isDirLike = entry.isDirectory() || (entry.isSymbolicLink() && await safeStatDir(fullPath, warn))
        if (segRegex.test(entry.name)) {
          if (remIdx + 1 >= remainingSegments.length) return true
          if (isDirLike) {
            if (depth + 1 > maxDepth) return true
            const childReal = entry.isSymbolicLink() ? await realBeyond(fullPath) : join(realDir, entry.name)
            queue.push({ dir: fullPath, realDir: childReal, remIdx: remIdx + 1, depth: depth + 1 })
          }
        }
        if (remIdx === 0 && isDirLike) {
          if (depth + 1 > maxDepth) return true
          const childReal = entry.isSymbolicLink() ? await realBeyond(fullPath) : join(realDir, entry.name)
          queue.push({ dir: fullPath, realDir: childReal, remIdx: 0, depth: depth + 1 })
        }
      }
    }
    return false
  }

  async function checkGlobSegmentsSymlinks(startDir, segments, { resolvedSearchBase, self, memo }) {
    if (!startDir || segments.length === 0 || !privacy.hasOtherProtectedBots(self)) return
    const compiled = segments.map(seg => (
      seg === '**' || seg === '.' || seg === '..' ? null : globSegmentToRegex(seg, { allowBraces: true })
    ))
    const maxDepth = 64
    const maxDirs = 16384
    const startReal = await realBeyond(startDir)
    const queue = [{ dir: startDir, realDir: startReal, segIdx: 0, depth: 0 }]
    const visited = new Set()
    let dirsVisited = 0
    let truncated = false

    while (queue.length > 0) {
      if (dirsVisited >= maxDirs) {
        truncated = true
        break
      }
      const { dir, realDir, segIdx, depth } = queue.shift()
      if (segIdx >= segments.length) continue
      const visitKey = `${foldPath(realDir)}::${segIdx}`
      if (visited.has(visitKey)) continue
      visited.add(visitKey)
      dirsVisited += 1

      const seg = segments[segIdx]
      if (seg === '.') {
        queue.push({ dir, realDir, segIdx: segIdx + 1, depth })
        continue
      }
      if (seg === '..') {
        const upLexical = resolve(dir, '..')
        const upReal = resolve(realDir, '..')
        await assertNoProtectedPath(upLexical, { self, search: true, base: resolvedSearchBase, memo })
        if (foldPath(upReal) !== foldPath(upLexical)) {
          await assertNoProtectedPath(upReal, { self, search: true, base: resolvedSearchBase, memo })
        }
        if (segIdx + 1 < segments.length) {
          if (depth + 1 > maxDepth) {
            truncated = true
            break
          }
          const upLexicalReal = await realBeyond(upLexical)
          queue.push({ dir: upLexical, realDir: upLexicalReal, segIdx: segIdx + 1, depth: depth + 1 })
          if (foldPath(upReal) !== foldPath(upLexical)) {
            queue.push({ dir: upReal, realDir: upReal, segIdx: segIdx + 1, depth: depth + 1 })
          }
        }
        continue
      }
      if (seg === '**') {
        if (segIdx + 1 < segments.length) {
          queue.push({ dir, realDir, segIdx: segIdx + 1, depth })
        }
        const entries = await readDirEntries(dir, memo)
        for (const entry of entries) {
          const fullPath = join(dir, entry.name)
          if (entry.isSymbolicLink()) {
            const hit = await privacy.ownerOfPath(fullPath, {
              self,
              search: true,
              base: resolvedSearchBase,
              memo,
            })
            if (hit && hit.owner?.id !== self) {
              const remaining = segments.slice(segIdx + 1)
              if (remaining.length === 0 || remaining.every(s => s === '**')) {
                throw new BotError('forbidden', `Access to ${hit.matched ?? fullPath} is blocked by privacy isolation.`)
              }
              if (await hasMatchingEntryInside(fullPath, remaining, { memo })) {
                throw new BotError('forbidden', `Access to ${hit.matched ?? fullPath} is blocked by privacy isolation.`)
              }
            } else if (await safeStatDir(fullPath, warn)) {
              if (depth + 1 > maxDepth) {
                truncated = true
                break
              }
              const targetReal = await realBeyond(fullPath)
              queue.push({ dir: fullPath, realDir: targetReal, segIdx, depth: depth + 1 })
            }
          } else if (entry.isDirectory()) {
            if (depth + 1 > maxDepth) {
              truncated = true
              break
            }
            queue.push({
              dir: fullPath,
              realDir: join(realDir, entry.name),
              segIdx,
              depth: depth + 1,
            })
          }
        }
        if (truncated) break
        continue
      }

      const segRegex = compiled[segIdx]
      const entries = await readDirEntries(dir, memo)
      for (const entry of entries) {
        if (!segRegex.test(entry.name)) continue
        const fullPath = join(dir, entry.name)
        if (entry.isSymbolicLink()) {
          await assertNoProtectedPath(fullPath, {
            self,
            search: true,
            base: resolvedSearchBase,
            memo,
          })
          if (segIdx + 1 < segments.length && await safeStatDir(fullPath, warn)) {
            if (depth + 1 > maxDepth) {
              truncated = true
              break
            }
            const targetReal = await realBeyond(fullPath)
            queue.push({ dir: fullPath, realDir: targetReal, segIdx: segIdx + 1, depth: depth + 1 })
          }
        } else if (entry.isDirectory()) {
          await assertNoProtectedPath(fullPath, {
            self,
            search: true,
            base: resolvedSearchBase,
            memo,
          })
          if (segIdx + 1 < segments.length) {
            if (depth + 1 > maxDepth) {
              truncated = true
              break
            }
            queue.push({
              dir: fullPath,
              realDir: join(realDir, entry.name),
              segIdx: segIdx + 1,
              depth: depth + 1,
            })
          }
        }
      }
      if (truncated) break
    }

    if (truncated || (dirsVisited >= maxDirs && queue.length > 0)) {
      throw new BotError('forbidden', 'Glob traversal limit exceeded near protected scope.')
    }
  }

  async function checkGlobPattern(pat, searchBase, { self, memo }) {
    if (typeof pat !== 'string' || pat.trim() === '') return
    const resolvedSearchBase = searchBase ? resolve(searchBase) : resolve('.')
    const { branches, overflowed, hasRemaining } = expandBraceAlternationsWithMeta(pat, {
      requireComma: true,
      allowSequence: true,
      allowFallback: false,
    })
    if ((overflowed || hasRemaining) && hasBraceSpanWithPathOrDotDot(pat) && privacy.hasOtherProtectedBots(self)) {
      throw new BotError('forbidden', 'Overly complex brace pattern crossing paths near protected scope.')
    }
    const candidates = (overflowed || hasRemaining) ? [...new Set([...branches, pat])] : branches
    for (const branch of candidates) {
      const prefix = staticPatternPrefix(branch)
      if (prefix) {
        await assertNoProtectedPath(prefix, { self, search: true, base: resolvedSearchBase, memo })
      }
      const firstWildIdx = branch.search(/[*?[{]/)
      if (firstWildIdx !== -1) {
        const beforeWild = branch.slice(0, firstWildIdx)
        const lastSep = Math.max(beforeWild.lastIndexOf('/'), beforeWild.lastIndexOf('\\'))
        const segStart = lastSep + 1
        const restAfterStart = branch.slice(segStart)
        const nextSepRel = restAfterStart.search(/[\\/]/)
        const segEnd = nextSepRel === -1 ? branch.length : segStart + nextSepRel
        const parentPrefix = branch.slice(0, segStart)
        let parentDir = resolvedSearchBase
        if (parentPrefix) {
          const expandedPrefix = expandHome(parentPrefix)
          parentDir = isAbsolute(expandedPrefix)
            ? resolve(expandedPrefix)
            : resolve(resolvedSearchBase, expandedPrefix)
        }
        const wildSegments = restAfterStart.split(/[\\/]+/).filter(Boolean)
        await checkGlobSegmentsSymlinks(parentDir, wildSegments, { resolvedSearchBase, self, memo })

        const afterWildcard = branch.slice(segEnd + 1)
        const postWildDotDots = afterWildcard
          ? afterWildcard.split(/[\\/]+/).filter(s => s === '..').length
          : 0
        if (postWildDotDots > 0) {
          const hopBases = parentDir === resolvedSearchBase
            ? [resolvedSearchBase]
            : [parentDir, resolvedSearchBase]
          const maxHops = Math.min(postWildDotDots, 64)
          for (const startParent of hopBases) {
            let curParent = startParent
            for (let hop = 0; hop < maxHops; hop += 1) {
              const nextParent = resolve(curParent, '..')
              if (nextParent === curParent) break
              curParent = nextParent
              await assertNoProtectedPath(curParent, { self, search: true, base: resolvedSearchBase, memo })
            }
          }
        }
      }
      await assertNoProtectedText(branch, { self, base: resolvedSearchBase, memo })
    }
  }

  function resolveBase(exec, caller) {
    return exec?.cwd
      ?? exec?.agent?.session?.header?.cwd
      ?? caller?.task?.workDir
      ?? caller?.bot?.workDir
      ?? (caller?.bot?.workspaceId ? resolveWorkspacePath?.(caller.bot.workspaceId) : undefined)
      ?? getTeamDir?.()
  }

  async function resolveAllowedRoots(caller) {
    if (!caller?.bot) return []
    if (caller.bot.private === true) {
      if (!caller.bot.workDir) {
        throw new BotError('forbidden', 'Private Bots require a dedicated working folder.')
      }
      return [await realBeyond(caller.bot.workDir)]
    }
    const rawDirs = [
      caller.bot.workDir,
      !caller.bot.workDir && caller.bot.workspaceId ? resolveWorkspacePath?.(caller.bot.workspaceId) : undefined,
      ...(caller.bot.extraDirs ?? []),
      caller.owner?.room?.workDir,
      ...(caller.owner?.room?.extraDirs ?? []),
    ].filter(v => typeof v === 'string' && v.trim() !== '')
    if (rawDirs.length === 0) {
      const teamDir = getTeamDir?.()
      if (teamDir) rawDirs.push(teamDir)
    }
    const canonical = []
    for (const dir of rawDirs) {
      canonical.push(await realBeyond(dir))
    }
    return [...new Set(canonical)]
  }

  async function assertNoProtectedPath(targetPath, { self, search = false, base, memo }) {
    if (typeof targetPath !== 'string' || targetPath.trim() === '') return
    const hit = await privacy.ownerOfPath(targetPath, { self, search, base, memo })
    if (hit && hit.owner?.id !== self) {
      throw new BotError('forbidden', `Access to ${hit.matched ?? targetPath} is blocked by privacy isolation.`)
    }
  }

  async function assertNoProtectedText(text, {
    self,
    base,
    extraBases,
    prevBases,
    memo,
    dialect = 'posix',
    strictShell = false,
    checkGlob,
    initialVars,
    initialNesting,
    initialDirStack,
  } = {}) {
    if (typeof text !== 'string' || text.trim() === '') return
    const hit = await privacy.ownerInText(text, {
      self,
      base,
      extraBases,
      prevBases,
      memo,
      dialect,
      strictShell,
      checkGlobPattern: checkGlob,
      initialVars,
      initialNesting,
      initialDirStack,
    })
    if (hit && hit.owner?.id !== self) {
      throw new BotError('forbidden', `Command or query references protected target (${hit.matched ?? hit.kind}) and is blocked.`)
    }
  }

  async function requestApprovalOrForbid(exec, caller, { reason, displayReason, privacyScoped = false }) {
    const needsNonNever = caller.bot?.private === true || caller.privacyScoped === true || privacyScoped === true
    if (needsNonNever) {
      await privacy.enforceNonNeverPolicy(exec?.agent, privacyScoped ? { ...caller, privacyScoped: true } : caller)
    }
    const approval = ctx.get?.('approval')
    if (!approval || typeof approval.request !== 'function' || !exec?.agent?.session) {
      if (privacyScoped && caller.bot?.private !== true && caller.privacyScoped !== true) {
        await privacy.restoreNonPrivatePolicy?.(exec?.agent, caller)
      }
      throw new BotError('forbidden', 'User approval is required for this cross-boundary action, but no approval service is available.')
    }
    let outcome
    try {
      outcome = await approval.request({
        agent: exec.agent,
        toolName: exec.name,
        ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
        reason,
        displayReason,
        ...(exec.signal ? { signal: exec.signal } : {}),
      })
    } catch (cause) {
      throw new BotError('forbidden', 'Cross-boundary approval failed.', { cause })
    } finally {
      if (privacyScoped && caller.bot?.private !== true && caller.privacyScoped !== true) {
        await privacy.restoreNonPrivatePolicy?.(exec?.agent, caller)
      }
    }
    if (!isApprovedOutcome(outcome)) {
      throw new BotError('forbidden', `Cross-boundary ${exec.name} was not approved (${outcome ?? 'denied'}).`)
    }
  }

  async function verifyExternalWriteWithToctou(exec, caller, {
    rawTargets = [],
    base,
    resolveEffectiveBase,
    payload,
    allowedRoots,
    search = false,
  }) {
    const self = caller.bot.id
    const preBot = caller.bot
    const preWorkDir = preBot.workDir
    const preExtras = [...(preBot.extraDirs ?? [])]
    const preSessionBase = resolveBase(exec, caller)
    const preBase = typeof resolveEffectiveBase === 'function'
      ? resolveEffectiveBase(preSessionBase)
      : (base ?? preSessionBase)

    const resolvedList = []
    for (const entry of rawTargets) {
      const raw = typeof entry === 'string' ? entry : entry?.raw
      const itemBase = typeof entry === 'string' ? preBase : (entry?.base ?? preBase)
      if (typeof raw !== 'string' || raw.trim() === '') continue
      await assertNoProtectedPath(raw, { self, search, base: itemBase, memo: new Map() })
      const expanded = expandHome(raw.trim())
      const resolved = itemBase ? resolve(itemBase, expanded) : resolve(expanded)
      const canonical = await realBeyond(resolved)
      if (!allowedRoots.some(root => within(canonical, root))) {
        const lstatChain = await captureLstatChain(resolved)
        resolvedList.push({ raw, base: itemBase, resolved, canonical, lstatChain })
      }
    }

    const targetsForHash = resolvedList.map(item => item.canonical)
    const prePayloadHash = sha256Hex({ toolName: exec.name, targets: targetsForHash, payload })

    const summaryList = targetsForHash.length > 0 ? targetsForHash.join(', ') : exec.name
    await requestApprovalOrForbid(exec, caller, {
      reason: `Allow ${preBot.name} to run ${exec.name} outside its working folder: ${summaryList}`,
      displayReason: {
        en: `Allow ${preBot.name} to run ${exec.name} outside its working folder (${summaryList})?`,
        zh: `允许 ${preBot.name} 在工作目录之外执行 ${exec.name}（${summaryList}）？`,
      },
    })

    // Immediate post-approval TOCTOU recheck against live state and filesystem
    const liveState = getState?.() ?? {}
    const liveBot = liveState?.bots?.[self]
    if (!liveBot || Boolean(liveBot.private) !== Boolean(preBot.private) || liveBot.workDir !== preWorkDir) {
      throw new BotError('forbidden', 'Bot state changed during approval; external operation aborted.')
    }
    const liveExtras = [...(liveBot.extraDirs ?? [])]
    if (liveExtras.length !== preExtras.length || liveExtras.some((d, i) => d !== preExtras[i])) {
      throw new BotError('forbidden', 'Bot extra folders changed during approval; external operation aborted.')
    }
    const postSessionBase = resolveBase(exec, caller)
    if (postSessionBase !== preSessionBase) {
      throw new BotError('forbidden', 'Working directory changed during approval; external operation aborted.')
    }
    const postBase = typeof resolveEffectiveBase === 'function'
      ? resolveEffectiveBase(postSessionBase)
      : postSessionBase
    if (postBase !== preBase) {
      throw new BotError('forbidden', 'Working directory changed during approval; external operation aborted.')
    }

    const postMemo = new Map()
    const postCanonicals = []
    for (const item of resolvedList) {
      await assertNoProtectedPath(item.raw, { self, search, base: item.base, memo: postMemo })
      const clash = await privacy.privateClash(item.raw, { excludeBotId: self, base: item.base, memo: postMemo })
      if (clash && clash.owner?.id !== self) {
        throw new BotError('forbidden', 'Target path became protected during approval; external operation aborted.')
      }
      const expanded = expandHome(item.raw.trim())
      const postResolved = item.base ? resolve(item.base, expanded) : resolve(expanded)
      const postCanonical = await realBeyond(postResolved)
      if (postResolved !== item.resolved || postCanonical !== item.canonical) {
        throw new BotError('forbidden', 'Target path drifted or symlink changed during approval; aborted (TOCTOU).')
      }
      const postChain = await captureLstatChain(postResolved)
      if (!verifyLstatChain(item.lstatChain, postChain)) {
        throw new BotError('forbidden', 'Filesystem metadata or symlink chain changed during approval; aborted (TOCTOU).')
      }
      postCanonicals.push(postCanonical)
    }

    const postPayloadHash = sha256Hex({
      toolName: exec.name,
      targets: postCanonicals,
      payload: extractWritePayload(exec.name, exec.arguments),
    })
    if (postPayloadHash !== prePayloadHash) {
      throw new BotError('forbidden', 'Operation payload changed during approval; aborted (TOCTOU).')
    }
  }

  function extractWritePayload(toolName, args) {
    if (toolName === 'write') return { file_path: args?.file_path, content: args?.content }
    if (toolName === 'edit') {
      return {
        file_path: args?.file_path,
        old_string: args?.old_string,
        new_string: args?.new_string,
        replace_all: args?.replace_all,
      }
    }
    if (toolName === 'str_replace_editor') {
      return {
        command: args?.command,
        path: args?.path,
        file_text: args?.file_text,
        old_str: args?.old_str,
        new_str: args?.new_str,
        insert_line: args?.insert_line,
      }
    }
    if (toolName === 'apply_patch') return { input: args?.input }
    if (toolName === 'present') return { files: args?.files }
    if (toolName === 'bash' || toolName === 'pwsh') {
      return { command: args?.command, workdir: args?.workdir, sandbox_permissions: args?.sandbox_permissions }
    }
    if (toolName === 'terminal_open') return { type: args?.type, name: args?.name, cwd: args?.cwd }
    if (toolName === 'terminal_send') return { sessionId: args?.sessionId, text: args?.text }
    if (toolName === 'run_code') return { code: args?.code, sandbox_permissions: args?.sandbox_permissions }
    return args ?? {}
  }

  function safeResolveBot(ref) {
    if (typeof ref !== 'string' || ref.trim() === '') return undefined
    try {
      return resolveBotRef?.(ref.trim())
    } catch {
      const bots = Object.values(getState?.()?.bots ?? {})
      const trimmed = ref.trim()
      return bots.find(b => b.id === trimmed || String(b.name ?? '').trim().toLowerCase() === trimmed.toLowerCase())
    }
  }

  function resolveOutboundTarget(toolName, args, caller) {
    const self = caller.bot.id
    if (toolName === 'omnimux_bot_delegate' || toolName === 'omnimux_bot_note') {
      const target = safeResolveBot(args?.to)
      if (!target || target.id === self) return { resolvable: false }
      return {
        resolvable: true,
        targetBotId: target.id,
        targetSessionId: target.sessionId,
        targetPrivate: target.private === true,
        targetLabel: target.name ?? target.id,
      }
    }
    if (toolName === 'omnimux_bot_ask_back') {
      const explicit = typeof args?.work_id === 'string' && args.work_id.trim() !== '' ? args.work_id.trim() : undefined
      const resolved = explicit
        ? resolveWork?.(explicit)
        : (caller.work && caller.work.kind !== 'foreground' ? resolveWork?.(caller.work.workId) : undefined)
      const callerBotId = resolved?.work?.from ?? resolved?.dbWork?.meta?.callerBotId
      const target = callerBotId ? botOf?.(callerBotId) : undefined
      if (!resolved || !target) return { resolvable: false }
      return {
        resolvable: true,
        targetBotId: target.id,
        targetWorkId: resolved.id,
        targetPrivate: target.private === true,
        targetLabel: target.name ?? target.id,
      }
    }
    if (toolName === 'omnimux_bot_answer_work') {
      const explicit = typeof args?.work_id === 'string' && args.work_id.trim() !== '' ? args.work_id.trim() : undefined
      const trigger = getLiveTurnInfo?.(caller.sessionId)
      let resolved
      if (explicit) resolved = resolveWork?.(explicit)
      else if (trigger?.askWork) resolved = resolveWork?.(trigger.askWork)
      else {
        const waiting = needInputWorksFor?.(self) ?? []
        if (waiting.length === 1) resolved = waiting[0]
      }
      const workerId = resolved?.work?.to
      const target = workerId ? botOf?.(workerId) : undefined
      if (!resolved || !target) return { resolvable: false }
      return {
        resolvable: true,
        targetBotId: target.id,
        targetWorkId: resolved.id,
        targetPrivate: target.private === true,
        targetLabel: target.name ?? target.id,
      }
    }
    if (toolName === 'omnimux_bot_cancel_work') {
      const key = typeof args?.target === 'string' ? args.target.trim() : ''
      if (!key) return { resolvable: false }
      const byRef = resolveWork?.(key)
      if (byRef) {
        const fromBot = byRef.work?.from ? botOf?.(byRef.work.from) : undefined
        const toBot = byRef.work?.to ? botOf?.(byRef.work.to) : undefined
        const crossPrivate = (fromBot?.private === true && fromBot.id !== self) || (toBot?.private === true && toBot.id !== self)
        return {
          resolvable: true,
          targetWorkId: byRef.id,
          targetBotId: toBot?.id ?? fromBot?.id,
          targetPrivate: crossPrivate,
          privacyScoped: Boolean(byRef.dbWork?.privacyScoped),
          targetLabel: toBot?.name ?? byRef.id,
        }
      }
      const targetBot = safeResolveBot(key)
      if (!targetBot) return { resolvable: false }
      return {
        resolvable: true,
        targetBotId: targetBot.id,
        targetPrivate: targetBot.private === true && targetBot.id !== self,
        targetLabel: targetBot.name ?? targetBot.id,
      }
    }
    if (toolName === 'omnimux_bot_group_post') {
      const room = pickRoom?.(args?.group)
      if (!room) return { resolvable: false }
      const hasPrivateMember = (room.members ?? []).some(id => botOf?.(id)?.private === true)
      return {
        resolvable: true,
        targetRoomId: room.id,
        targetPrivate: hasPrivateMember,
        targetLabel: room.name ?? room.id,
      }
    }
    if (toolName === 'session_send_message') {
      const sid = typeof args?.session_id === 'string' ? args.session_id.trim() : ''
      if (!sid) return { resolvable: false }
      const direct = ownerOf?.(sid)
      return {
        resolvable: true,
        targetSessionId: sid,
        targetBotId: direct?.bot?.id ?? null,
        targetPrivate: Boolean(direct?.privateArchive || (direct?.bot?.private === true && direct.bot.id !== self)),
        targetLabel: direct?.bot?.name ?? sid,
      }
    }
    return { resolvable: false }
  }

  async function verifyOutboundSendWithToctou(exec, caller) {
    const self = caller.bot.id
    const args = exec?.arguments ?? {}
    if (exec.name === 'omnimux_bot_group_post' && caller.bot.private === true) {
      throw new BotError('forbidden', 'Private Bots cannot post to group chats.')
    }

    const preTarget = resolveOutboundTarget(exec.name, args, caller)
    if (exec.name === 'session_send_message' && typeof args?.session_id === 'string' && args.session_id.trim()) {
      const foreign = await privacy.ownerOfSession(args.session_id.trim(), { selfBotId: self })
      if (foreign && foreign.id !== self) {
        throw new BotError('forbidden', 'Cannot send messages into a private Bot or protected archive session.')
      }
    }
    if (preTarget.targetPrivate) {
      throw new BotError('forbidden', 'Cannot target a private Bot or protected archive.')
    }

    const needsApproval = caller.bot.private === true || caller.privacyScoped === true || preTarget.privacyScoped === true
    if (!needsApproval) return

    if (!preTarget.resolvable) return

    const payloadHash = sha256Hex({ toolName: exec.name, args })
    const snapshot = {
      senderId: self,
      targetBotId: preTarget.targetBotId ?? null,
      targetSessionId: preTarget.targetSessionId ?? null,
      targetWorkId: preTarget.targetWorkId ?? null,
      targetRoomId: preTarget.targetRoomId ?? null,
      targetPrivate: false,
      payloadHash,
    }

    await requestApprovalOrForbid(exec, caller, {
      reason: `Allow ${caller.bot.name} to send ${exec.name} to ${preTarget.targetLabel}`,
      displayReason: {
        en: `Allow ${caller.bot.name} to send ${exec.name} to ${preTarget.targetLabel}?`,
        zh: `允许 ${caller.bot.name} 向 ${preTarget.targetLabel} 发送 ${exec.name} 吗？`,
      },
      privacyScoped: preTarget.privacyScoped === true,
    })

    // Immediate post-approval TOCTOU recheck against live state and coordDb
    const liveState = getState?.() ?? {}
    const liveSender = liveState?.bots?.[self]
    if (!liveSender) {
      throw new BotError('forbidden', 'Sender Bot no longer exists; outbound send aborted.')
    }
    const postPayloadHash = sha256Hex({ toolName: exec.name, args: exec?.arguments ?? {} })
    if (postPayloadHash !== snapshot.payloadHash) {
      throw new BotError('forbidden', 'Outbound payload changed during approval; aborted (TOCTOU).')
    }
    const postTarget = resolveOutboundTarget(exec.name, exec?.arguments ?? {}, caller)
    if (!postTarget.resolvable || postTarget.targetPrivate) {
      throw new BotError('forbidden', 'Target became private or unavailable during approval; aborted (TOCTOU).')
    }
    if (
      (postTarget.targetBotId ?? null) !== snapshot.targetBotId
      || (postTarget.targetSessionId ?? null) !== snapshot.targetSessionId
      || (postTarget.targetWorkId ?? null) !== snapshot.targetWorkId
      || (postTarget.targetRoomId ?? null) !== snapshot.targetRoomId
    ) {
      throw new BotError('forbidden', 'Outbound target drifted during approval; aborted (TOCTOU).')
    }
    if (snapshot.targetBotId && liveState?.bots?.[snapshot.targetBotId]?.private === true && snapshot.targetBotId !== self) {
      throw new BotError('forbidden', 'Target Bot became private during approval; aborted (TOCTOU).')
    }
    if (snapshot.targetSessionId) {
      const foreign = await privacy.ownerOfSession(snapshot.targetSessionId, { selfBotId: self })
      if (foreign && foreign.id !== self) {
        throw new BotError('forbidden', 'Target session became protected during approval; aborted (TOCTOU).')
      }
    }
    if (snapshot.targetWorkId) {
      const db = getCoordDb?.()
      const liveWork = db && !db.isClosed?.() ? db.getWork?.(snapshot.targetWorkId) : undefined
      if (!liveWork || ['done', 'failed', 'stopped'].includes(liveWork.status)) {
        throw new BotError('forbidden', 'Target work changed state during approval; aborted (TOCTOU).')
      }
    }
    privacy.markOutboundApproved(exec)
  }

  async function filterWorkspaceOutput(res, self) {
    const filterItems = async (items) => {
      const kept = []
      const memo = new Map()
      for (const item of items) {
        if (!item?.path || !(await privacy.ownerOfPath(item.path, { self, search: true, memo }))) {
          kept.push(item)
        }
      }
      return kept
    }
    return rewriteArrayResult(res, filterItems)
  }

  async function filterSessionOutput(res, self) {
    const filterItems = async (items) => {
      const kept = []
      for (const item of items) {
        if (!item?.session_id || !(await privacy.ownerOfSession(item.session_id, { selfBotId: self }))) {
          kept.push(item)
        }
      }
      return kept
    }
    return rewriteArrayResult(res, filterItems)
  }

  async function rewriteArrayResult(res, filterFn) {
    if (Array.isArray(res)) return filterFn(res)
    if (res && typeof res === 'object') {
      if (Array.isArray(res.value)) {
        const filtered = await filterFn(res.value)
        return {
          ...res,
          value: filtered,
          ...(Array.isArray(res.content) ? { content: [{ type: 'text', text: JSON.stringify(filtered) }] } : {}),
        }
      }
      const rawText = res.content?.[0]?.text
      if (typeof rawText === 'string') {
        let parsed
        let isJson = false
        try {
          parsed = JSON.parse(rawText)
          isJson = true
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err
          // Non-JSON text (e.g. tool error message); fail closed below unless res.isError === true.
        }
        if (isJson && Array.isArray(parsed)) {
          const filtered = await filterFn(parsed)
          return {
            ...res,
            ...(res.value !== undefined && res.isError !== true ? { value: filtered } : {}),
            content: [{ type: 'text', text: JSON.stringify(filtered) }],
          }
        }
        if (res.isError !== true) {
          warn?.('omnimux-bots: unexpected non-array listing result; returning empty list for privacy safety')
          return {
            ...res,
            ...(res.value !== undefined ? { value: [] } : {}),
            content: [{ type: 'text', text: '[]' }],
          }
        }
      }
      if (res.value !== undefined && res.isError !== true) {
        warn?.('omnimux-bots: unexpected non-array listing result; returning empty list for privacy safety')
        return {
          ...res,
          value: [],
          ...(Array.isArray(res.content) ? { content: [{ type: 'text', text: '[]' }] } : {}),
        }
      }
    }
    return res
  }

  return async function crossBoundaryGuard(exec, caller) {
    if (!caller?.bot) {
      const rawSid = exec?.agent?.id ?? exec?.agent?.session?.id
      const rawOwner = rawSid ? ownerOf?.(rawSid) : undefined
      if (rawOwner?.blocked) {
        throw new BotError('stale', 'This Bot session is closed or archived.')
      }
      return undefined
    }

    const self = caller.bot.id
    const name = exec?.name
    const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}
    const base = resolveBase(exec, caller)
    const memo = new Map()
    const isScoped = caller.bot.private === true || caller.privacyScoped === true

    // 1. Outbound send tools
    if (
      name === 'omnimux_bot_delegate'
      || name === 'omnimux_bot_note'
      || name === 'omnimux_bot_ask_back'
      || name === 'omnimux_bot_answer_work'
      || name === 'omnimux_bot_cancel_work'
      || name === 'omnimux_bot_group_post'
      || name === 'session_send_message'
    ) {
      await verifyOutboundSendWithToctou(exec, caller)
      return undefined
    }

    // 2. Read-only file tools
    if (Object.hasOwn(READ_FILE_ARGS, name)) {
      for (const target of READ_FILE_ARGS[name](args)) {
        await assertNoProtectedPath(target, { self, search: false, base, memo })
      }
      if ((name === 'office_convert' || name === 'office_recalculate') && typeof args?.output === 'string' && args.output.trim()) {
        await assertNoProtectedPath(args.output, { self, search: false, base, memo })
        if (isScoped) {
          const allowedRoots = await resolveAllowedRoots(caller)
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: [args.output],
            base,
            payload: { input: args?.input, output: args?.output, format: args?.format },
            allowedRoots,
          })
        }
      }
      return undefined
    }

    // 3. Mutating / deliverable file tools
    if (name === 'write' || name === 'edit' || name === 'str_replace_editor' || name === 'apply_patch' || name === 'present') {
      let targets = []
      let isReadOnlyView = false
      if (name === 'write' || name === 'edit') {
        targets = [args?.file_path].filter(Boolean)
      } else if (name === 'str_replace_editor') {
        targets = [args?.path].filter(Boolean)
        isReadOnlyView = args?.command === 'view'
      } else if (name === 'apply_patch') {
        targets = extractPatchTargets(args?.input)
      } else if (name === 'present') {
        targets = Array.isArray(args?.files) ? args.files.map(f => f?.path).filter(Boolean) : []
      }
      for (const target of targets) {
        await assertNoProtectedPath(target, { self, search: false, base, memo })
      }
      if (!isReadOnlyView && isScoped && targets.length > 0) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const needsApproval = []
        for (const t of targets) {
          const canon = await realBeyond(resolve(base ?? '', expandHome(String(t))))
          if (!allowedRoots.some(root => within(canon, root))) {
            needsApproval.push(t)
          }
        }
        if (needsApproval.length > 0 || (caller.bot.private === true && args?.sandbox_permissions !== undefined && targets.length > 0)) {
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: needsApproval.length > 0 ? needsApproval : targets,
            base,
            payload: extractWritePayload(name, args),
            allowedRoots,
          })
        }
      }
      return undefined
    }

    // 4. Search tools (glob, grep)
    if (name === 'glob' || name === 'grep') {
      const searchPath = typeof args?.path === 'string' && args.path.trim() !== '' ? args.path : '.'
      await assertNoProtectedPath(searchPath, { self, search: true, base, memo })
      const resolvedSearchBase = base ? resolve(base, expandHome(searchPath)) : resolve(expandHome(searchPath))
      const patternFields = name === 'glob'
        ? [args?.pattern]
        : [args?.include, args?.glob]
      let hasPatternFilter = false
      let requiresFullWalk = false
      for (const pat of patternFields) {
        if (typeof pat !== 'string' || pat.trim() === '') continue
        hasPatternFilter = true
        if (name === 'grep' && pat.startsWith('!')) {
          requiresFullWalk = true
          continue
        }
        await checkGlobPattern(pat, resolvedSearchBase, { self, memo })
        if (name === 'grep' && privacy.hasOtherProtectedBots(self)) {
          const { branches, overflowed, hasRemaining } = expandBraceAlternationsWithMeta(pat, {
            requireComma: true,
            allowSequence: true,
            allowFallback: false,
          })
          const grepBranches = (overflowed || hasRemaining) ? [...new Set([...branches, pat])] : branches
          for (const branch of grepBranches) {
            if (!branch || branch === '**') continue
            if (!branch.includes('/') && !branch.includes('\\')) {
              await checkGlobPattern(`**/${branch}`, resolvedSearchBase, { self, memo })
            }
          }
        }
      }
      if (name === 'grep' && (!hasPatternFilter || requiresFullWalk) && privacy.hasOtherProtectedBots(self)) {
        await checkGlobSegmentsSymlinks(resolvedSearchBase, ['**'], { resolvedSearchBase, self, memo })
      }
      if (name === 'grep' && typeof args?.pattern === 'string') {
        await assertNoProtectedText(args.pattern, { self, base: resolvedSearchBase, memo })
      }
      return undefined
    }

    // 5. Shell, Terminal, and PTC (bash, pwsh, terminal_open, terminal_send, terminal_close, run_code)
    if (name === 'bash' || name === 'pwsh') {
      const dialect = name === 'pwsh' ? 'pwsh' : 'posix'
      const dshHome = ctx.get?.('dshHome')
      const rawArgsWorkdir = typeof args?.workdir === 'string' && args.workdir.trim() !== '' ? args.workdir.trim() : undefined
      if (rawArgsWorkdir) {
        await assertNoProtectedPath(rawArgsWorkdir, { self, search: true, base, memo })
      }
      const resolveShellBase = (sessionBase) => {
        const rawWd = typeof exec?.arguments?.workdir === 'string' && exec.arguments.workdir.trim() !== ''
          ? exec.arguments.workdir.trim()
          : undefined
        if (!rawWd) return sessionBase
        return sessionBase ? resolve(sessionBase, expandHome(rawWd)) : resolve(expandHome(rawWd))
      }
      const effectiveBase = resolveShellBase(base)
      if (typeof args?.command === 'string') {
        await assertNoProtectedText(args.command, {
          self,
          base: effectiveBase,
          memo,
          dialect,
          strictShell: true,
          checkGlob: checkGlobPattern,
        })
      }
      if (isScoped) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const externalTargets = []
        if (rawArgsWorkdir) {
          const canonDir = await realBeyond(effectiveBase)
          if (!allowedRoots.some(root => within(canonDir, root))) {
            externalTargets.push({ raw: rawArgsWorkdir, base })
          }
        }
        for (const cand of extractCommandPaths(args?.command, { dialect, dshHome })) {
          const resolved = effectiveBase ? resolve(effectiveBase, expandHome(cand)) : resolve(expandHome(cand))
          if (isBenignReadOnlySystemPath(resolved)) continue
          const canon = await realBeyond(resolved)
          if (!allowedRoots.some(root => within(canon, root))) {
            externalTargets.push(cand)
          }
        }
        if (externalTargets.length > 0 || args?.sandbox_permissions !== undefined) {
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: externalTargets,
            base: effectiveBase,
            resolveEffectiveBase: resolveShellBase,
            payload: extractWritePayload(name, args),
            allowedRoots,
            search: true,
          })
        }
      }
      return undefined
    }

    if (name === 'terminal_open') {
      const rawCwd = typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : undefined
      const effectiveCwd = rawCwd ? (base ? resolve(base, expandHome(rawCwd)) : resolve(expandHome(rawCwd))) : base
      const openDialect = args?.type === 'pwsh' ? 'pwsh' : 'posix'
      if (effectiveCwd) {
        await assertNoProtectedPath(effectiveCwd, { self, search: true, base, memo })
      }
      if (isScoped && effectiveCwd) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const canonCwd = await realBeyond(effectiveCwd)
        if (!allowedRoots.some(root => within(canonCwd, root))) {
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: [rawCwd ?? effectiveCwd],
            base,
            payload: extractWritePayload(name, args),
            allowedRoots,
            search: true,
          })
        }
      }
      return {
        after: async (res) => {
          const sid = res?.value?.sessionId ?? res?.sessionId
          if (typeof sid === 'string' && sid) {
            terminalDialects.set(sid, openDialect)
            terminalPendingLines.delete(sid)
            terminalVars.set(sid, new Map())
            terminalShellMeta.set(sid, defaultShellMeta())
            if (effectiveCwd) {
              const canon = await realBeyond(effectiveCwd)
              const initialList = dedupeCwdList([canon, effectiveCwd])
              terminalCwds.set(sid, initialList)
            }
          }
          return res
        },
      }
    }

    if (name === 'terminal_send') {
      const sid = typeof args?.sessionId === 'string' ? args.sessionId : undefined
      const resolveCandidateCwds = (sessionBase) => {
        const list = typeof exec?.arguments?.sessionId === 'string' ? terminalCwds.get(exec.arguments.sessionId) : undefined
        if (Array.isArray(list) && list.length > 0) return list
        return sessionBase ? [sessionBase] : []
      }
      const resolveTerminalBase = sessionBase => resolveCandidateCwds(sessionBase)[0] ?? sessionBase
      const candidateCwds = resolveCandidateCwds(base)
      const termCwd = candidateCwds[0] ?? base
      const dialect = (sid ? terminalDialects.get(sid) : undefined) ?? 'posix'
      const dshHome = ctx.get?.('dshHome')
      const pendingLine = sid ? (terminalPendingLines.get(sid) ?? '') : ''
      const rawInputText = typeof args?.text === 'string' ? args.text : ''
      const combinedText = `${pendingLine}${rawInputText}`
      const sessionVars = sid ? terminalVars.get(sid) : undefined
      const sessionMeta = sid ? (terminalShellMeta.get(sid) ?? defaultShellMeta()) : defaultShellMeta()

      if (privacy.hasOtherProtectedBots(self) || isScoped) {
        assertSafeShellInputText(rawInputText, { interactivePty: true })
        assertSafeShellInputText(combinedText, { interactivePty: true })
        if (dialect === 'posix') {
          const histErr = findInteractiveHistexpandReason(combinedText)
          if (histErr) {
            throw new BotError('forbidden', histErr)
          }
        }
        if (candidateCwds.length > MAX_TERMINAL_CWDS) {
          throw new BotError('forbidden', 'Too many candidate terminal directories near protected scope.')
        }
      }
      for (const cwdCand of candidateCwds) {
        await assertNoProtectedPath(cwdCand, { self, search: true, base, memo })
      }
      const candidatePrevCwds = sid ? terminalPrevCwds.get(sid) : undefined
      if (combinedText !== '') {
        await assertNoProtectedText(combinedText, {
          self,
          base: termCwd,
          extraBases: candidateCwds,
          prevBases: candidatePrevCwds,
          memo,
          dialect,
          strictShell: true,
          checkGlob: checkGlobPattern,
          initialVars: sessionVars,
          initialNesting: sessionMeta,
          initialDirStack: sessionMeta.dirStack,
        })
      }
      if (isScoped) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const externalTargets = []
        for (const cwdCand of candidateCwds) {
          const canonTerm = await realBeyond(cwdCand)
          if (!allowedRoots.some(root => within(canonTerm, root))) {
            externalTargets.push(cwdCand)
          }
        }
        const pathBases = candidateCwds.length > 0 ? candidateCwds : [termCwd]
        for (const cand of extractCommandPaths(combinedText, { dialect, dshHome, initialVars: sessionVars })) {
          for (const pBase of pathBases) {
            const resolved = pBase ? resolve(pBase, expandHome(cand)) : resolve(expandHome(cand))
            if (isBenignReadOnlySystemPath(resolved)) continue
            const canon = await realBeyond(resolved)
            if (!allowedRoots.some(root => within(canon, root))) {
              externalTargets.push({ raw: cand, base: pBase })
            }
          }
        }
        if (externalTargets.length > 0) {
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: externalTargets,
            base: termCwd,
            resolveEffectiveBase: resolveTerminalBase,
            payload: extractWritePayload(name, args),
            allowedRoots,
            search: true,
          })
        }
      }
      return {
        after: async (res) => {
          if (res?.isError !== true && sid && (typeof args?.text === 'string' || combinedText !== '')) {
            let submittedText = ''
            let nextPending = ''
            if (args?.submit !== false) {
              submittedText = combinedText
            } else {
              const lastNl = Math.max(combinedText.lastIndexOf('\n'), combinedText.lastIndexOf('\r'))
              if (lastNl !== -1) {
                submittedText = combinedText.slice(0, lastNl + 1)
                nextPending = combinedText.slice(lastNl + 1)
              } else {
                nextPending = combinedText
              }
            }
            if (nextPending) {
              terminalPendingLines.set(sid, nextPending)
            } else {
              terminalPendingLines.delete(sid)
            }
            if (submittedText) {
              const meta = terminalShellMeta.get(sid) ?? defaultShellMeta()
              let curCwds = dedupeCwdList(terminalCwds.get(sid) ?? (termCwd ? [termCwd] : []))
              let prevCwds = dedupeCwdList(meta.hasChangedDir ? (terminalPrevCwds.get(sid) ?? []) : [])
              const homeVal = homedir()
              const dshVal = typeof dshHome === 'string' && dshHome !== '' ? dshHome : dshHomeOf(process.env.DSH_HOME)
              const prevVars = terminalVars.get(sid)
              const segments = parseShellSegments(submittedText, {
                dialect,
                env: {
                  HOME: homeVal,
                  DSH_HOME: dshVal,
                  ...(curCwds[0] ? { PWD: curCwds[0] } : {}),
                  ...(meta.hasChangedDir && prevCwds[0] ? { OLDPWD: prevCwds[0] } : {}),
                },
                initialVars: prevVars,
                initialNesting: meta,
              })
              const persistentVars = new Map()
              if (prevVars instanceof Map) {
                for (const [k, v] of prevVars.entries()) {
                  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && v instanceof Set) {
                    persistentVars.set(k, new Set(v))
                  }
                }
              }
              persistentVars.set('HOME', new Set([homeVal.slice(0, 4096)]))
              persistentVars.set('DSH_HOME', new Set([dshVal.slice(0, 4096)]))
              persistentVars.set('TMPDIR', new Set([tmpdir().slice(0, 4096)]))
              const syncPersistentPwd = () => {
                if (curCwds.length > 0) persistentVars.set('PWD', new Set(curCwds.slice(0, 16)))
                if (meta.hasChangedDir && prevCwds.length > 0) {
                  const oldPwdVals = prevCwds.slice(0, 16)
                  if (meta.oldPwdMayBeUnset && !oldPwdVals.includes('')) oldPwdVals.push('')
                  persistentVars.set('OLDPWD', new Set(oldPwdVals))
                }
              }
              syncPersistentPwd()
              const addPersistentVar = (name, value) => {
                if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return
                const val = String(value ?? '').slice(0, 4096)
                let set = persistentVars.get(name)
                if (!set) {
                  if (persistentVars.size >= 64) return
                  set = new Set()
                  persistentVars.set(name, set)
                }
                if (!set.has(val) && set.size < 16) {
                  set.add(val)
                }
              }
              for (const seg of segments) {
                applySegmentAssignmentsToVars(seg, {
                  vars: persistentVars,
                  addVar: addPersistentVar,
                  dialect,
                  home: homeVal,
                  curDirs: curCwds,
                  prevDirs: prevCwds,
                  dirStack: meta.dirStack,
                })
                if (seg.definesFunction && ['cd', 'pushd', 'popd', 'chdir'].includes(seg.definesFunction.toLowerCase())) {
                  meta.cdShadowed = true
                }
                const firstTok = seg.tokens[0]?.dequoted
                if (dialect === 'posix' && firstTok === 'set') {
                  for (let tIdx = 1; tIdx < seg.tokens.length; tIdx += 1) {
                    const flag = seg.tokens[tIdx].dequoted
                    if (flag === '--') break
                    if (/^-[A-Za-z]*e/.test(flag) || (flag === '-o' && seg.tokens[tIdx + 1]?.dequoted === 'errexit')) {
                      meta.errexit = true
                    }
                  }
                }
                const cdAction = extractCdActionFromSegment(seg, dialect)
                if (!cdAction) continue
                // Subshells `(cd ..)` run in a forked child and never alter parent shell cwd
                if (seg.subshellDepth > 0) continue
                if (cdAction.hasInvalidFlag || cdAction.hasExtraArgs || !cdAction.isBuiltinOrBare) continue

                const isUnconditionalTopLevel = seg.subshellDepth === 0
                  && seg.controlDepth === 0
                  && !seg.precededByPipe
                  && !seg.followedByPipe
                  && !seg.precededByCondOp
                  && !seg.followedByBackground
                  && !(Array.isArray(seg.redirects) && seg.redirects.length > 0)
                  && !meta.cdShadowed
                  && !meta.errexit

                if (cdAction.kind === 'popd') {
                  if (cdAction.isStackOp && meta.dirStack.length > 0) {
                    const stackEntries = meta.dirStack.flat()
                    prevCwds = dedupeCwdList([...prevCwds, ...curCwds])
                    curCwds = dedupeCwdList([...curCwds, ...stackEntries])
                    syncPersistentPwd()
                    continue
                  }
                  if (cdAction.noCdFlag || cdAction.isStackOp || meta.dirStack.length === 0) continue
                  const popped = meta.dirStack.pop()
                  prevCwds = dedupeCwdList([...prevCwds, ...curCwds])
                  curCwds = dedupeCwdList([...curCwds, ...popped])
                  syncPersistentPwd()
                  continue
                }

                if (cdAction.isDash) {
                  if (cdAction.noCdFlag) {
                    if (cdAction.kind === 'pushd') {
                      meta.dirStack.push([...prevCwds])
                    }
                    continue
                  }
                  if (!meta.hasChangedDir && prevCwds.length === 0) {
                    continue
                  }
                  if (cdAction.kind === 'pushd') {
                    meta.dirStack.push([...curCwds])
                  }
                  if (
                    isUnconditionalTopLevel
                    && meta.hasChangedDir
                    && curCwds.length <= 2
                    && prevCwds.length <= 2
                    && meta.dirStack.length === 0
                    && cdAction.kind !== 'pushd'
                  ) {
                    const swap = curCwds
                    curCwds = prevCwds
                    prevCwds = swap
                  } else {
                    const nextUnion = dedupeCwdList([...curCwds, ...prevCwds])
                    prevCwds = dedupeCwdList([...prevCwds, ...curCwds])
                    curCwds = nextUnion
                  }
                  if (isUnconditionalTopLevel && prevCwds.length <= 2) meta.oldPwdMayBeUnset = false
                  else if (!isUnconditionalTopLevel && !meta.hasChangedDir) meta.oldPwdMayBeUnset = true
                  meta.hasChangedDir = true
                  syncPersistentPwd()
                  continue
                }

                if (cdAction.isSwap) {
                  if (!cdAction.noCdFlag && meta.dirStack.length > 0) {
                    const top = meta.dirStack.pop()
                    meta.dirStack.push([...curCwds])
                    prevCwds = dedupeCwdList([...prevCwds, ...curCwds])
                    curCwds = dedupeCwdList([...curCwds, ...top])
                    meta.hasChangedDir = true
                    syncPersistentPwd()
                  }
                  continue
                }

                if (cdAction.isStackOp) {
                  if (!cdAction.noCdFlag && meta.dirStack.length > 0) {
                    const stackEntries = meta.dirStack.flat()
                    prevCwds = dedupeCwdList([...prevCwds, ...curCwds])
                    curCwds = dedupeCwdList([...curCwds, ...stackEntries])
                    meta.hasChangedDir = true
                    syncPersistentPwd()
                  }
                  continue
                }

                const dynCdBranches = []
                const dynCdUnquotedTilde = new Set()
                let hasDynEmptyIfs = false
                if (cdAction.targetTok?.expandableDollars?.size > 0) {
                  const tok = cdAction.targetTok
                  const rawList = [
                    tok.rawDequoted,
                    ...(tok.rawBraceBranches ?? []),
                    ...(tok.braceBranches ?? []),
                    tok.dequoted,
                  ].filter(Boolean)
                  for (const b of new Set(rawList)) {
                    if (!b || !b.includes('$')) continue
                    const bAllowTilde = isFormUnquotedTilde(tok, b)
                    const expRes = expandParamString(b, { vars: persistentVars, addVar: addPersistentVar, dialect, updateVars: false })
                    for (const v of expRes.variants) {
                      if (v) {
                        dynCdBranches.push(v)
                        if (bAllowTilde && v.startsWith('~')) dynCdUnquotedTilde.add(v)
                      } else if (v === '') {
                        dynCdBranches.push('')
                      }
                    }
                  }
                  if (dialect === 'posix' && tok.hasUnquotedDollar && Array.isArray(tok.cells)) {
                    const ifsRes = splitPosixCellsWithIfs(tok.cells, { vars: persistentVars, addVar: addPersistentVar, dialect })
                    for (const w of ifsRes.words) dynCdBranches.push(w)
                    if (ifsRes.wordLists.some(wl => wl.length === 0)) hasDynEmptyIfs = true
                  }
                }
                const validEntries = []
                const distinctCanons = new Set()
                const cdPathEntries = dialect === 'posix' && typeof process.env.CDPATH === 'string' && process.env.CDPATH !== ''
                  ? process.env.CDPATH.split(':')
                  : []
                let usedOldPwdTilde = false
                const isUnquotedHomeFallbackBranch = (branch) => (
                  dialect === 'posix'
                  && cdAction.kind === 'cd'
                  && (branch === '' || /^\s+$/.test(branch))
                  && (cdAction.targetTok?.hasUnquotedDollar || !cdAction.targetTok?.hasQuotesOrEscapes)
                )
                const cdTokIfs = dialect === 'posix' && cdAction.targetTok?.hasUnquotedDollar
                  ? (cdAction.targetTok.ifsWords ?? [])
                  : []
                const cdBranchCandidates = [
                  ...cdAction.branches,
                  ...(cdAction.targetTok?.braceBranches ?? []),
                  ...cdTokIfs,
                  ...dynCdBranches,
                ]
                const hasEmptyCdIfsWordList = hasDynEmptyIfs || (
                  dialect === 'posix'
                  && cdAction.kind === 'cd'
                  && cdAction.targetTok?.hasUnquotedDollar
                  && (cdAction.targetTok.ifsWordLists ?? []).some(wl => wl.length === 0)
                )
                if (hasEmptyCdIfsWordList) cdBranchCandidates.push('')
                for (const branch of [...new Set(cdBranchCandidates)]) {
                  const isHomeFallback = isUnquotedHomeFallbackBranch(branch)
                  if (!branch && !isHomeFallback) continue
                  const allowBranchTilde = !isHomeFallback && (isFormUnquotedTilde(cdAction.targetTok, branch) || dynCdUnquotedTilde.has(branch))
                  if (allowBranchTilde && /^~-(?:$|[\\/])/.test(branch)) {
                    usedOldPwdTilde = true
                  }
                  const expandedDests = isHomeFallback
                    ? [homeVal]
                    : expandShellTilde(branch, {
                      allowTilde: allowBranchTilde,
                      home: homeVal,
                      curDirs: curCwds,
                      prevDirs: prevCwds,
                      dirStack: meta.dirStack,
                    })
                  for (const expandedDest of expandedDests) {
                    const isBareRel = !isHomeFallback
                      && dialect === 'posix'
                      && !isAbsolute(expandedDest)
                      && !expandedDest.startsWith('./')
                      && !expandedDest.startsWith('../')
                      && expandedDest !== '.'
                      && expandedDest !== '..'
                      && (!allowBranchTilde || !branch.startsWith('~'))
                    for (const curBase of (curCwds.length > 0 ? curCwds : [undefined])) {
                      const cands = []
                      if (isBareRel && cdPathEntries.length > 0) {
                        for (const cp of cdPathEntries) {
                          const cpBase = cp === '' ? curBase : (curBase ? resolve(curBase, expandHome(cp)) : resolve(expandHome(cp)))
                          cands.push(cpBase ? resolve(cpBase, expandedDest) : resolve(expandedDest))
                        }
                      }
                      cands.push(curBase ? resolve(curBase, expandedDest) : resolve(expandedDest))
                      for (const nextCand of cands) {
                        if (!(await safeAccessibleDir(nextCand, warn))) continue
                        const nextCanon = await realBeyond(nextCand)
                        const protectedHit = await privacy.ownerOfPath(nextCanon, { self, search: true })
                        if (protectedHit) continue
                        distinctCanons.add(foldPath(nextCanon))
                        validEntries.push(nextCanon)
                        if (foldPath(nextCand) !== foldPath(nextCanon)) {
                          validEntries.push(nextCand)
                        }
                      }
                    }
                  }
                }
                const dedupedValid = dedupeCwdList(validEntries)
                if (dedupedValid.length === 0) continue

                if (cdAction.noCdFlag) {
                  if (cdAction.kind === 'pushd') {
                    meta.dirStack.push(dedupedValid)
                  }
                  continue
                }

                if (cdAction.kind === 'pushd') {
                  meta.dirStack.push([...curCwds])
                }
                if (
                  isUnconditionalTopLevel
                  && (!usedOldPwdTilde || meta.hasChangedDir)
                  && curCwds.length <= 2
                  && distinctCanons.size === 1
                  && meta.dirStack.length === 0
                ) {
                  prevCwds = curCwds
                  curCwds = dedupedValid
                  meta.oldPwdMayBeUnset = false
                } else {
                  if (!isUnconditionalTopLevel && !meta.hasChangedDir) {
                    meta.oldPwdMayBeUnset = true
                  }
                  prevCwds = dedupeCwdList([...prevCwds, ...curCwds])
                  curCwds = dedupeCwdList([...curCwds, ...dedupedValid])
                }
                meta.hasChangedDir = true
                syncPersistentPwd()
              }
              if (segments.nesting) {
                meta.subshellDepth = segments.nesting.subshellDepth
                meta.controlDepth = segments.nesting.controlDepth
                meta.caseDepth = segments.nesting.caseDepth
                meta.braceGroupDepth = segments.nesting.braceGroupDepth
              }
              terminalShellMeta.set(sid, meta)
              if (curCwds.length > 0) {
                terminalCwds.set(sid, curCwds)
                if (meta.hasChangedDir && prevCwds.length > 0) terminalPrevCwds.set(sid, prevCwds)
              }
              syncPersistentPwd()
              terminalVars.set(sid, persistentVars)
            }
          }
          return res
        },
      }
    }

    if (name === 'terminal_close') {
      return {
        after: (res) => {
          if (typeof args?.sessionId === 'string') {
            terminalCwds.delete(args.sessionId)
            terminalPrevCwds.delete(args.sessionId)
            terminalDialects.delete(args.sessionId)
            terminalPendingLines.delete(args.sessionId)
            terminalVars.delete(args.sessionId)
            terminalShellMeta.delete(args.sessionId)
          }
          return res
        },
      }
    }

    if (name === 'run_code') {
      if (typeof args?.code === 'string') {
        const dshHome = ctx.get?.('dshHome')
        if (privacy.hasOtherProtectedBots(self) || caller.bot.private === true) {
          if (privacy.hasDirectHostModuleAccess(args.code)) {
            throw new BotError('forbidden', 'Direct host module access in run_code is blocked by privacy policy.')
          }
        }
        await assertNoProtectedText(args.code, { self, base, memo })
        const normalizedCode = normalizeCodeExpressions(args.code)
        if (normalizedCode !== args.code) {
          await assertNoProtectedText(normalizedCode, { self, base, memo })
        }
        if (isScoped) {
          const allowedRoots = await resolveAllowedRoots(caller)
          const externalTargets = []
          for (const cand of extractCommandPaths(args.code, { isCode: true, dshHome })) {
            const resolved = base ? resolve(base, expandHome(cand)) : resolve(expandHome(cand))
            if (isBenignReadOnlySystemPath(resolved)) continue
            const canon = await realBeyond(resolved)
            if (!allowedRoots.some(root => within(canon, root))) {
              externalTargets.push(cand)
            }
          }
          if (externalTargets.length > 0 || args?.sandbox_permissions !== undefined) {
            await verifyExternalWriteWithToctou(exec, caller, {
              rawTargets: externalTargets,
              base,
              payload: extractWritePayload(name, args),
              allowedRoots,
              search: true,
            })
          }
        }
      }
      return undefined
    }

    // 6. Subagent & Worktree tools
    if (name === 'subagent' || name === 'subagent_fork' || name === 'working_directory') {
      const dirArgs = [args?.cwd, args?.workdir, args?.cd, args?.path].filter(v => typeof v === 'string' && v.trim() !== '')
      for (const dir of dirArgs) {
        await assertNoProtectedPath(dir, { self, search: true, base, memo })
      }
      if (isScoped && dirArgs.length > 0) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const externalTargets = []
        for (const dir of dirArgs) {
          const canon = await realBeyond(base ? resolve(base, expandHome(dir)) : resolve(expandHome(dir)))
          if (!allowedRoots.some(root => within(canon, root))) externalTargets.push(dir)
        }
        if (externalTargets.length > 0) {
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: externalTargets,
            base,
            payload: args,
            allowedRoots,
            search: true,
          })
        }
      }
      return undefined
    }

    if (name === 'enter_worktree') {
      if (base) await assertNoProtectedPath(base, { self, search: true, base, memo })
      if (typeof args?.name === 'string') await assertNoProtectedText(args.name, { self, base, memo })
      if (typeof args?.from === 'string') await assertNoProtectedText(args.from, { self, base, memo })
      if (caller.bot.private === true) {
        const allowedRoots = await resolveAllowedRoots(caller)
        await verifyExternalWriteWithToctou(exec, caller, {
          rawTargets: base ? [base] : [],
          base,
          payload: args,
          allowedRoots,
          search: true,
        })
      }
      return undefined
    }

    // 7. Session query & listing tools
    if (name === 'session_event_search' || name === 'session_trace' || name === 'session_event_trace' || name === 'session_event_read') {
      if (typeof args?.session_id === 'string' && args.session_id.trim() !== '') {
        const owner = await privacy.ownerOfSession(args.session_id.trim(), { selfBotId: self })
        if (owner && owner.id !== self) {
          throw new BotError('forbidden', 'Cannot inspect a private Bot or protected archive session.')
        }
      }
      return undefined
    }

    if (name === 'session_search') {
      const checkedIds = [
        ...(Array.isArray(args?.session_ids) ? args.session_ids : []),
        ...(Array.isArray(args?.parent_session_ids) ? args.parent_session_ids : []),
      ]
      for (const sid of checkedIds) {
        if (typeof sid !== 'string' || sid.trim() === '') continue
        const owner = await privacy.ownerOfSession(sid.trim(), { selfBotId: self })
        if (owner && owner.id !== self) {
          throw new BotError('forbidden', 'Cannot search a private Bot or protected archive session.')
        }
      }
      if (privacy.hasOtherProtectedBots(self)) {
        const hasIds = Array.isArray(args?.session_ids) && args.session_ids.length > 0
        const hasParents = Array.isArray(args?.parent_session_ids) && args.parent_session_ids.length > 0
        if (args?.include_root_sessions === true || (!hasIds && !hasParents)) {
          throw new BotError('forbidden', 'Unfiltered session_search is blocked while private Bots or protected archives exist.')
        }
      }
      return undefined
    }

    if (name === 'list_workspace') {
      if (!privacy.hasOtherProtectedBots(self)) return undefined
      return {
        after: res => filterWorkspaceOutput(res, self),
      }
    }

    if (name === 'list_session') {
      if (!privacy.hasOtherProtectedBots(self)) return undefined
      if (typeof args?.workspace_id === 'string' && args.workspace_id.trim() !== '') {
        const wsPath = resolveWorkspacePath?.(args.workspace_id.trim())
        if (wsPath) {
          await assertNoProtectedPath(wsPath, { self, search: true, base, memo })
        }
      }
      return {
        after: res => filterSessionOutput(res, self),
      }
    }

    return undefined
  }
}
