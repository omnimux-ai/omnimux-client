import { homedir, tmpdir } from 'node:os'
import { dshHomeOf } from './folders.js'
import {
  PWSH_VAR_TOKEN_RE,
  SHELL_APPEND_RE,
  SHELL_ASSIGN_PREFIXES,
  SHELL_ASSIGN_RE,
  SHELL_COMPOUND_PREFIXES,
  SHELL_INDEXED_ASSIGN_RE,
  SHELL_VAR_NAME_RE,
  checkBareDollarStrict,
  decodeAnsiCSequence,
  expandBraceAlternationsWithMeta,
  expandParamString,
  findMatchingParamBrace,
  isDangerousEnvVar,
  stripShellLineContinuations,
} from './privacy-shell-expand.js'
import {
  expandCellBraces,
  extractUnquotedAssignTildeParts,
  hasUnquotedTildeInCells,
  splitPosixCellsWithIfs,
} from './privacy-shell-vars.js'
import { checkStrictCommandGate } from './privacy-shell-gate.js'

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
