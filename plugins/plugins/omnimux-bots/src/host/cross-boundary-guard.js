import { createHash } from 'node:crypto'
import { lstat, readlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, parse as parsePath, resolve } from 'node:path'
import { expandHome, realBeyond, within } from './folders.js'
import { BotError } from './state.js'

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

function extractCommandPaths(command, { isCode = false } = {}) {
  if (typeof command !== 'string' || command.trim() === '') return []
  const home = homedir()
  const expanded = command.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home)
  const rawTokens = new Set()

  for (const lit of extractStringLiterals(expanded)) {
    rawTokens.add(lit)
  }
  if (!isCode) {
    for (const m of expanded.matchAll(/(?:^|[\s;|&><(=,])((?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><()]+)+)/g)) {
      if (m[1]) rawTokens.add(m[1])
    }
    for (const m of expanded.matchAll(/(?:>{1,2}|<)\s*([^\s'"`;|&><()]+)/g)) {
      if (m[1]) rawTokens.add(m[1])
    }
    for (const part of expanded.split(/[\s;|&><()]+/)) {
      const cleaned = part.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
      if (!cleaned) continue
      const eq = cleaned.indexOf('=')
      const rhs = eq > 0 && eq < cleaned.length - 1 ? cleaned.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, '') : cleaned
      rawTokens.add(rhs)
    }
  }

  const paths = []
  for (const raw of rawTokens) {
    const tok = raw.replace(/^file:\/\//i, '').replace(/\\ /g, ' ').trim()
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
  return [...new Set(paths)]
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
} = {}) {
  const terminalCwds = new Map()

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

  async function assertNoProtectedText(text, { self, base, memo }) {
    if (typeof text !== 'string' || text.trim() === '') return
    const hit = await privacy.ownerInText(text, { self, base, memo })
    if (hit && hit.owner?.id !== self) {
      throw new BotError('forbidden', `Command or query references protected target (${hit.matched ?? hit.kind}) and is blocked.`)
    }
  }

  async function requestApprovalOrForbid(exec, caller, { reason, displayReason }) {
    if (caller.bot?.private === true) {
      await privacy.enforceNonNeverPolicy(exec?.agent, caller)
    }
    const approval = ctx.get?.('approval')
    if (!approval || typeof approval.request !== 'function' || !exec?.agent?.session) {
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
    }
    if (!isApprovedOutcome(outcome)) {
      throw new BotError('forbidden', `Cross-boundary ${exec.name} was not approved (${outcome ?? 'denied'}).`)
    }
  }

  async function verifyExternalWriteWithToctou(exec, caller, {
    rawTargets = [],
    base,
    payload,
    allowedRoots,
    search = false,
  }) {
    const self = caller.bot.id
    const preBot = caller.bot
    const preWorkDir = preBot.workDir
    const preExtras = [...(preBot.extraDirs ?? [])]
    const preBase = base

    const resolvedList = []
    for (const raw of rawTargets) {
      if (typeof raw !== 'string' || raw.trim() === '') continue
      await assertNoProtectedPath(raw, { self, search, base: preBase, memo: new Map() })
      const expanded = expandHome(raw.trim())
      const resolved = preBase ? resolve(preBase, expanded) : resolve(expanded)
      const canonical = await realBeyond(resolved)
      if (!allowedRoots.some(root => within(canonical, root))) {
        const lstatChain = await captureLstatChain(resolved)
        resolvedList.push({ raw, resolved, canonical, lstatChain })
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
    if (resolveBase(exec, caller) !== preBase) {
      throw new BotError('forbidden', 'Working directory changed during approval; external operation aborted.')
    }

    const postMemo = new Map()
    const postCanonicals = []
    for (const item of resolvedList) {
      await assertNoProtectedPath(item.raw, { self, search, base: preBase, memo: postMemo })
      const clash = await privacy.privateClash(item.raw, { excludeBotId: self, base: preBase, memo: postMemo })
      if (clash && clash.owner?.id !== self) {
        throw new BotError('forbidden', 'Target path became protected during approval; external operation aborted.')
      }
      const expanded = expandHome(item.raw.trim())
      const postResolved = preBase ? resolve(preBase, expanded) : resolve(expanded)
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

    const needsApproval = caller.bot.private === true || caller.privacyScoped === true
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
        try {
          const parsed = JSON.parse(rawText)
          if (Array.isArray(parsed)) {
            const filtered = await filterFn(parsed)
            return { ...res, content: [{ type: 'text', text: JSON.stringify(filtered) }] }
          }
        } catch {}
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
      for (const pat of patternFields) {
        if (typeof pat !== 'string' || pat.trim() === '') continue
        const prefix = staticPatternPrefix(pat)
        if (prefix && (prefix.includes('..') || prefix.startsWith('/') || prefix.startsWith('\\') || prefix.startsWith('~') || /^[A-Za-z]:/.test(prefix))) {
          await assertNoProtectedPath(prefix, { self, search: true, base: resolvedSearchBase, memo })
        }
        await assertNoProtectedText(pat, { self, base: resolvedSearchBase, memo })
      }
      if (name === 'grep' && typeof args?.pattern === 'string') {
        await assertNoProtectedText(args.pattern, { self, base: resolvedSearchBase, memo })
      }
      return undefined
    }

    // 5. Shell, Terminal, and PTC (bash, pwsh, terminal_open, terminal_send, terminal_close, run_code)
    if (name === 'bash' || name === 'pwsh') {
      if (typeof args?.workdir === 'string' && args.workdir.trim() !== '') {
        await assertNoProtectedPath(args.workdir, { self, search: true, base, memo })
      }
      const effectiveBase = typeof args?.workdir === 'string' && args.workdir.trim() !== ''
        ? (base ? resolve(base, expandHome(args.workdir.trim())) : resolve(expandHome(args.workdir.trim())))
        : base
      if (typeof args?.command === 'string') {
        await assertNoProtectedText(args.command, { self, base: effectiveBase, memo })
      }
      if (isScoped) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const externalTargets = []
        if (typeof args?.workdir === 'string' && args.workdir.trim() !== '') {
          const canonDir = await realBeyond(effectiveBase)
          if (!allowedRoots.some(root => within(canonDir, root))) {
            externalTargets.push(args.workdir)
          }
        }
        for (const cand of extractCommandPaths(args?.command)) {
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
          if (typeof sid === 'string' && sid && effectiveCwd) {
            terminalCwds.set(sid, await realBeyond(effectiveCwd))
          }
          return res
        },
      }
    }

    if (name === 'terminal_send') {
      const termCwd = (typeof args?.sessionId === 'string' ? terminalCwds.get(args.sessionId) : undefined) ?? base
      if (termCwd) {
        await assertNoProtectedPath(termCwd, { self, search: true, base, memo })
      }
      if (typeof args?.text === 'string') {
        await assertNoProtectedText(args.text, { self, base: termCwd, memo })
      }
      if (isScoped) {
        const allowedRoots = await resolveAllowedRoots(caller)
        const externalTargets = []
        if (termCwd) {
          const canonTerm = await realBeyond(termCwd)
          if (!allowedRoots.some(root => within(canonTerm, root))) {
            externalTargets.push(termCwd)
          }
        }
        for (const cand of extractCommandPaths(args?.text)) {
          const resolved = termCwd ? resolve(termCwd, expandHome(cand)) : resolve(expandHome(cand))
          if (isBenignReadOnlySystemPath(resolved)) continue
          const canon = await realBeyond(resolved)
          if (!allowedRoots.some(root => within(canon, root))) {
            externalTargets.push(cand)
          }
        }
        if (externalTargets.length > 0) {
          await verifyExternalWriteWithToctou(exec, caller, {
            rawTargets: externalTargets,
            base: termCwd,
            payload: extractWritePayload(name, args),
            allowedRoots,
            search: true,
          })
        }
      }
      return undefined
    }

    if (name === 'terminal_close') {
      return {
        after: (res) => {
          if (typeof args?.sessionId === 'string') terminalCwds.delete(args.sessionId)
          return res
        },
      }
    }

    if (name === 'run_code') {
      if (typeof args?.code === 'string') {
        if (privacy.hasOtherProtectedBots(self) || caller.bot.private === true) {
          if (privacy.hasDirectHostModuleAccess(args.code)) {
            throw new BotError('forbidden', 'Direct host module access in run_code is blocked by privacy policy.')
          }
        }
        await assertNoProtectedText(args.code, { self, base, memo })
        if (isScoped) {
          const allowedRoots = await resolveAllowedRoots(caller)
          const externalTargets = []
          for (const cand of extractCommandPaths(args.code, { isCode: true })) {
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
