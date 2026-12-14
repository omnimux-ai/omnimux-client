import { resolve } from 'node:path'
import { expandHome, realBeyond, within } from './folders.js'
import { BotError } from './state.js'
import {
  captureLstatChain,
  isApprovedOutcome,
  sha256Hex,
  verifyLstatChain,
} from './cross-boundary-paths.js'

export function createBoundaryApprovalPolicy({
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
}) {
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

  return {
    resolveBase,
    resolveAllowedRoots,
    assertNoProtectedPath,
    assertNoProtectedText,
    verifyExternalWriteWithToctou,
    extractWritePayload,
    verifyOutboundSendWithToctou,
    filterWorkspaceOutput,
    filterSessionOutput,
  }
}
