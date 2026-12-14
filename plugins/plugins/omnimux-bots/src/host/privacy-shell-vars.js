import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  PWSH_VAR_TOKEN_RE,
  SHELL_ASSIGN_PREFIXES,
  SHELL_ASSIGN_RE,
  SHELL_COMPOUND_PREFIXES,
  SHELL_VAR_NAME_RE,
  expandParamString,
  parseSequenceBody,
} from './privacy-shell-expand.js'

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

export function hasUnquotedTildeInCells(cells, dialect = 'posix') {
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

export function extractUnquotedAssignTildeParts(cells, dialect = 'posix') {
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

export function expandCellBraces(cells, {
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
