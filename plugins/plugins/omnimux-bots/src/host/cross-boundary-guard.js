import { resolve } from 'node:path'
import { expandHome, realBeyond, within } from './folders.js'
import { expandBraceAlternationsWithMeta } from './privacy.js'
import { BotError } from './state.js'
import { READ_FILE_ARGS, extractPatchTargets } from './cross-boundary-paths.js'
import { createBoundaryApprovalPolicy } from './cross-boundary-approvals.js'
import { createGlobBoundaryChecker } from './cross-boundary-glob.js'
import { createTerminalGuard } from './cross-boundary-terminal.js'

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
  getLiveTurnInfo,
  resolveWork,
  needInputWorksFor,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  const {
    resolveBase,
    resolveAllowedRoots,
    assertNoProtectedPath,
    assertNoProtectedText,
    verifyExternalWriteWithToctou,
    extractWritePayload,
    verifyOutboundSendWithToctou,
    filterWorkspaceOutput,
    filterSessionOutput,
  } = createBoundaryApprovalPolicy({
    ctx,
    privacy,
    getState,
    botOf,
    resolveBotRef,
    pickRoom,
    ownerOf,
    getCoordDb,
    getTeamDir,
    resolveWorkspacePath,
    getLiveTurnInfo,
    resolveWork,
    needInputWorksFor,
    warn,
  })

  const {
    checkGlobSegmentsSymlinks,
    checkGlobPattern,
  } = createGlobBoundaryChecker({
    privacy,
    warn,
    assertNoProtectedPath,
    assertNoProtectedText,
  })

  const { guardShellAndTerminalTool } = createTerminalGuard({
    ctx,
    privacy,
    warn,
    resolveAllowedRoots,
    assertNoProtectedPath,
    assertNoProtectedText,
    verifyExternalWriteWithToctou,
    extractWritePayload,
    checkGlobPattern,
  })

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

    const terminalResult = await guardShellAndTerminalTool({
      name,
      args,
      exec,
      caller,
      self,
      base,
      memo,
      isScoped,
    })
    if (terminalResult.handled) return terminalResult.value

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
