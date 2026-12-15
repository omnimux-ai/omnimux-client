import { homedir, tmpdir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import { dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import {
  applySegmentAssignmentsToVars,
  assertSafeShellInputText,
  expandParamString,
  expandShellTilde,
  extractCdActionFromSegment,
  findInteractiveHistexpandReason,
  isFormUnquotedTilde,
  normalizeCodeExpressions,
  parseShellSegments,
  safeAccessibleDir,
  splitPosixCellsWithIfs,
} from './privacy.js'
import { BotError } from './state.js'
import {
  extractCommandPaths,
  foldPath,
  isBenignReadOnlySystemPath,
} from './cross-boundary-paths.js'

export function createTerminalGuard({
  ctx,
  privacy,
  warn,
  resolveAllowedRoots,
  assertNoProtectedPath,
  assertNoProtectedText,
  verifyExternalWriteWithToctou,
  extractWritePayload,
  checkGlobPattern,
}) {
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

  async function guardShellAndTerminalTool({ name, args, exec, caller, self, base, memo, isScoped }) {
    if (
      name !== 'bash'
      && name !== 'pwsh'
      && name !== 'terminal_open'
      && name !== 'terminal_send'
      && name !== 'terminal_close'
      && name !== 'run_code'
    ) {
      return { handled: false, value: undefined }
    }
    async function run() {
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
    }
    return { handled: true, value: await run() }
  }

  return { guardShellAndTerminalTool }
}
