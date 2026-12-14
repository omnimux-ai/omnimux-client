import {
  SHELL_APPEND_RE,
  SHELL_ASSIGN_PREFIXES,
  SHELL_ASSIGN_RE,
  SHELL_COMPOUND_PREFIXES,
  SHELL_INDEXED_ASSIGN_RE,
  SHELL_INTERPRETER_NAMES,
  SHELL_VAR_NAME_RE,
  isDangerousEnvVar,
  parseSequenceBody,
} from './privacy-shell-expand.js'
import {
  ALLOWED_RUNTIME_RE,
  AWK_ATTACHED_ARG_SHORT,
  AWK_CMD_RE,
  AWK_PATH_ARG_SHORT,
  DYNAMIC_BUILTINS,
  SAFE_CLOSER_KEYWORDS,
  SAFE_CORE_COMMANDS,
  SAFE_NOOP_BUILTINS,
  SAFE_PWSH_CORE_COMMANDS,
  SAFE_XARGS_WC_SOURCES,
  SHELL_WRAPPER_PREFIXES,
  STANDALONE_COMPOUND_HEADERS,
  STRICT_CORE_OPTION_SPECS,
  STRICT_PWSH_CMDLET_SPECS,
  STRICT_SHELL_NAMES,
  STRICT_SHELL_WRAPPER_PREFIXES,
  STRICT_TTY_BUILTINS,
  SUBPROCESS_WRAPPER_PREFIXES,
  WRAPPER_PATH_ARG_SHORTS,
  WRAPPER_SPECS,
  XARGS_PIPE_SAFE_TARGETS,
  checkStrictCoreOptions,
  checkStrictPwshCmdletOptions,
  parseWrapperOptions,
} from './privacy-shell-specs.js'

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

export function skipCommandPrefixes(tokens, dialect = 'posix', { strictShell = false } = {}) {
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

export function checkStrictCommandGate(seg, dialect = 'posix') {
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
