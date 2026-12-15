import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import { BotError } from './state.js'
import {
  SHELL_ASSIGN_RE,
  SHELL_VAR_NAME_RE,
  assertSafeShellInputText,
  expandParamString,
  extractAttachedOptionPathTails,
  extractCommandSubstitutionScripts,
  unexpandedBracesToRegex,
} from './privacy-shell-expand.js'
import {
  applySegmentAssignmentsToVars,
  expandCellBraces,
  expandShellTilde,
  isAssignPartUnquotedTilde,
  isFormUnquotedTilde,
  splitPosixCellsWithIfs,
} from './privacy-shell-vars.js'
import { SAFE_CORE_COMMANDS, extractDiffOperandTokens } from './privacy-shell-specs.js'
import {
  extractCdActionFromSegment,
  extractSubshellScriptsFromSegment,
  getSegmentAttachedPathArgSpecs,
  isCdCommandName,
  skipCommandPrefixes,
} from './privacy-shell-gate.js'
import { parseShellSegments } from './privacy-shell-parser.js'
import {
  DRIVE_PATH_RE,
  MAX_CANDIDATE_BASES,
  PROTECTED_BASENAMES,
  foldPath,
  normalizeSlashAndDrive,
  safeAccessibleDir,
  safeStatDir,
} from './privacy-path-scope.js'

export function createPrivacyTextOwner({
  rootsList,
  protectedBots,
  hasOtherProtectedBots,
  regionsOf,
  sessionsOf,
  ownerOfPath,
  symlinkMapInBase,
  symlinkNamesInBase,
  collectNestedSymlinks,
  warn,
} = {}) {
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

  return { ownerInText }
}
