import { createHash } from 'node:crypto'
import { lstat, readlink, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, parse as parsePath, resolve } from 'node:path'
import { expandHome } from './folders.js'
import {
  expandShellTilde,
  extractAttachedOptionPathTails,
  extractCdActionFromSegment,
  extractCommandSubstitutionScripts,
  extractSubshellScriptsFromSegment,
  getSegmentAttachedPathArgSpecs,
  isAssignPartUnquotedTilde,
  isFormUnquotedTilde,
  normalizeCodeExpressions,
  parseSequenceBody,
  parseShellSegments,
} from './privacy.js'
import { BotError } from './state.js'

export const foldPath = p => (process.platform === 'linux' ? String(p ?? '') : String(p ?? '').toLowerCase())

export const READ_FILE_ARGS = Object.freeze({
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

export function sha256Hex(value) {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

export function extractPatchTargets(input) {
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

export function isBenignReadOnlySystemPath(absPath) {
  if (BENIGN_DEV_PATHS.has(absPath)) return true
  return BENIGN_BIN_PREFIXES.some(prefix => absPath.startsWith(prefix))
}

export function extractCommandPaths(command, { isCode = false, dialect = 'posix', depth = 0, dshHome, initialVars } = {}) {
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

export function hasBraceSpanWithPathOrDotDot(pattern) {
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

export function globSegmentToRegex(segment, { allowBraces = true, braceDepth = 0 } = {}) {
  const out = `^${compileGlobSegmentBody(segment, allowBraces, braceDepth)}$`
  try {
    return new RegExp(out, process.platform === 'linux' ? '' : 'i')
  } catch (err) {
    throw new BotError('forbidden', 'Unsafe or malformed glob pattern near protected scope.', { cause: err })
  }
}

export async function safeStatDir(targetPath, warn) {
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

export function staticPatternPrefix(pattern) {
  if (typeof pattern !== 'string' || pattern.trim() === '') return undefined
  const idx = pattern.search(/[*?[{]/)
  const raw = (idx === -1 ? pattern : pattern.slice(0, idx)).trim()
  if (!raw) return undefined
  return raw.endsWith('/') || raw.endsWith('\\') ? raw : (idx === -1 ? raw : dirname(raw))
}

export async function captureLstatChain(absPath) {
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

export function verifyLstatChain(preChain, postChain) {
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

export function isApprovedOutcome(outcome) {
  return outcome === 'allowed-once' || outcome === 'allowed-always'
}
