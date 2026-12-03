import { createHash } from 'node:crypto'
import { lstat, readdir, readlink, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, parse as parsePath, resolve } from 'node:path'
import { expandHome, realBeyond, within } from './folders.js'
import {
  expandBraceAlternations,
  extractCdTargetFromSegment,
  extractCommandSubstitutionScripts,
  extractSubshellScriptsFromSegment,
  normalizeCodeExpressions,
  parseShellSegments,
} from './privacy.js'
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

function extractCommandPaths(command, { isCode = false, dialect = 'posix', depth = 0 } = {}) {
  if (typeof command !== 'string' || command.trim() === '' || depth > 4) return []
  const home = homedir()
  const expanded = command.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, home)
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
    const segments = parseShellSegments(command, { dialect, env: { HOME: home } })
    let virtualRels = ['']
    let prevVirtualRels = ['']
    const isAnchored = p => p.startsWith('/') || p.startsWith('~') || /^[A-Za-z]:/.test(p)
    const applyVirtualBase = (tok, vRel) => {
      if (!vRel || isAnchored(tok)) return tok
      return isAnchored(vRel) ? resolve(vRel, expandHome(tok)) : join(vRel, tok)
    }
    const dedupeRels = list => [...new Set(list)].slice(0, 16)

    if (dialect === 'posix') {
      for (const subScript of extractCommandSubstitutionScripts(command)) {
        for (const subPath of extractCommandPaths(subScript, { dialect: 'posix', depth: depth + 1 })) {
          rawTokens.add(subPath)
        }
      }
    }

    for (const seg of segments) {
      for (const subScript of extractSubshellScriptsFromSegment(seg, dialect)) {
        for (const subPath of extractCommandPaths(subScript, { dialect: 'posix', depth: depth + 1 })) {
          rawTokens.add(subPath)
          for (const vRel of virtualRels) {
            rawTokens.add(applyVirtualBase(subPath, vRel))
          }
        }
      }

      const cdTarget = extractCdTargetFromSegment(seg.tokens, dialect)
      if (cdTarget) {
        const cdBranches = Array.isArray(cdTarget.braceBranches) && cdTarget.braceBranches.length > 0
          ? cdTarget.braceBranches
          : [cdTarget.dequoted]
        const rawForms = cdTarget.dequoted === '-'
          ? prevVirtualRels
          : [...cdBranches, cdTarget.dequoted, cdTarget.rawPreserved]
        for (const form of [...new Set(rawForms)]) {
          if (!form || form === '-') continue
          const targetPath = form === '~' ? home : form
          forcedCdTargets.add(targetPath)
          for (const vRel of virtualRels) {
            forcedCdTargets.add(applyVirtualBase(targetPath, vRel))
          }
        }
        if (cdTarget.dequoted === '-') {
          const swap = virtualRels
          virtualRels = prevVirtualRels
          prevVirtualRels = swap
        } else {
          const nextRels = []
          for (const cdRaw of cdBranches) {
            if (!cdRaw || cdRaw === '-') continue
            if (cdRaw === '~') {
              nextRels.push(home)
            } else if (isAnchored(cdRaw)) {
              nextRels.push(cdRaw)
            } else {
              for (const vRel of virtualRels) {
                nextRels.push(vRel ? (isAnchored(vRel) ? resolve(vRel, cdRaw) : join(vRel, cdRaw)) : cdRaw)
              }
            }
          }
          if (nextRels.length > 0) {
            prevVirtualRels = virtualRels
            virtualRels = dedupeRels(nextRels)
          }
        }
      }

      for (const tok of [...seg.tokens, ...seg.redirects]) {
        const forms = [...new Set([...(tok.braceBranches ?? []), tok.dequoted, tok.rawPreserved])]
        for (const form of forms) {
          if (!form) continue
          if (dialect === 'posix' && (form.includes('$(') || form.includes('`'))) {
            for (const subScript of extractCommandSubstitutionScripts(form)) {
              for (const subPath of extractCommandPaths(subScript, { dialect: 'posix', depth: depth + 1 })) {
                rawTokens.add(subPath)
                for (const vRel of virtualRels) {
                  rawTokens.add(applyVirtualBase(subPath, vRel))
                }
              }
            }
          }
          const cleaned = form.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
          if (!cleaned) continue
          rawTokens.add(cleaned)
          for (const vRel of virtualRels) {
            rawTokens.add(applyVirtualBase(cleaned, vRel))
          }
          const eq = cleaned.indexOf('=')
          if (eq > 0 && eq < cleaned.length - 1) {
            const rhs = cleaned.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, '')
            if (rhs) {
              rawTokens.add(rhs)
              for (const vRel of virtualRels) {
                rawTokens.add(applyVirtualBase(rhs, vRel))
              }
            }
          }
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

function globSegmentToRegex(segment) {
  let out = '^'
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
    } else if ('\\^$.|+(){}'.includes(ch)) {
      out += `\\${ch}`
    } else {
      out += ch
    }
  }
  out += '$'
  try {
    return new RegExp(out, process.platform === 'linux' ? '' : 'i')
  } catch (err) {
    throw new BotError('forbidden', 'Unsafe or malformed glob pattern near protected scope.', { cause: err })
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

  async function checkGlobSegmentsSymlinks(startDir, segments, { resolvedSearchBase, self, memo }) {
    if (!startDir || segments.length === 0) return
    const compiled = segments.map(seg => (
      seg === '**' || seg === '.' || seg === '..' ? null : globSegmentToRegex(seg)
    ))
    const maxDepth = 4
    const maxEntries = 256
    const queue = [{ dir: startDir, segIdx: 0, depth: 0 }]
    const visited = new Set()
    let entriesVisited = 0

    while (queue.length > 0 && entriesVisited < maxEntries) {
      const { dir, segIdx, depth } = queue.shift()
      if (segIdx >= segments.length) continue
      const visitKey = `${process.platform === 'linux' ? dir : dir.toLowerCase()}::${segIdx}`
      if (visited.has(visitKey)) continue
      visited.add(visitKey)

      const seg = segments[segIdx]
      if (seg === '.') {
        queue.push({ dir, segIdx: segIdx + 1, depth })
        continue
      }
      if (seg === '..') {
        const up = resolve(dir, '..')
        await assertNoProtectedPath(up, { self, search: true, base: resolvedSearchBase, memo })
        if (depth + 1 <= maxDepth) {
          queue.push({ dir: up, segIdx: segIdx + 1, depth: depth + 1 })
        }
        continue
      }
      if (seg === '**') {
        queue.push({ dir, segIdx: segIdx + 1, depth })
        if (depth + 1 <= maxDepth) {
          const entries = await readDirEntries(dir, memo)
          for (const entry of entries) {
            entriesVisited += 1
            if (entry.isDirectory()) {
              queue.push({ dir: join(dir, entry.name), segIdx, depth: depth + 1 })
            }
            if (entriesVisited >= maxEntries) break
          }
        }
        continue
      }

      const segRegex = compiled[segIdx]
      const entries = await readDirEntries(dir, memo)
      for (const entry of entries) {
        entriesVisited += 1
        if (segRegex.test(entry.name)) {
          if (entry.isSymbolicLink()) {
            await assertNoProtectedPath(join(dir, entry.name), {
              self,
              search: true,
              base: resolvedSearchBase,
              memo,
            })
          } else if (entry.isDirectory() && depth + 1 <= maxDepth) {
            queue.push({ dir: join(dir, entry.name), segIdx: segIdx + 1, depth: depth + 1 })
          }
        }
        if (entriesVisited >= maxEntries) break
      }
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

  async function assertNoProtectedText(text, { self, base, memo, dialect = 'posix' }) {
    if (typeof text !== 'string' || text.trim() === '') return
    const hit = await privacy.ownerInText(text, { self, base, memo, dialect })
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
      for (const pat of patternFields) {
        if (typeof pat !== 'string' || pat.trim() === '') continue
        for (const branch of expandBraceAlternations(pat)) {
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
            const parentDir = parentPrefix
              ? resolve(resolvedSearchBase, expandHome(parentPrefix))
              : resolvedSearchBase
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
      if (name === 'grep' && typeof args?.pattern === 'string') {
        await assertNoProtectedText(args.pattern, { self, base: resolvedSearchBase, memo })
      }
      return undefined
    }

    // 5. Shell, Terminal, and PTC (bash, pwsh, terminal_open, terminal_send, terminal_close, run_code)
    if (name === 'bash' || name === 'pwsh') {
      const dialect = name === 'pwsh' ? 'pwsh' : 'posix'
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
        await assertNoProtectedText(args.command, { self, base: effectiveBase, memo, dialect })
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
        for (const cand of extractCommandPaths(args?.command, { dialect })) {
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
            if (effectiveCwd) {
              const canon = await realBeyond(effectiveCwd)
              terminalCwds.set(sid, canon)
              terminalPrevCwds.set(sid, canon)
            }
          }
          return res
        },
      }
    }

    if (name === 'terminal_send') {
      const resolveTerminalBase = sessionBase => (
        typeof exec?.arguments?.sessionId === 'string' ? terminalCwds.get(exec.arguments.sessionId) : undefined
      ) ?? sessionBase
      const termCwd = resolveTerminalBase(base)
      const dialect = (typeof args?.sessionId === 'string' ? terminalDialects.get(args.sessionId) : undefined) ?? 'posix'
      if (termCwd) {
        await assertNoProtectedPath(termCwd, { self, search: true, base, memo })
      }
      if (typeof args?.text === 'string') {
        await assertNoProtectedText(args.text, { self, base: termCwd, memo, dialect })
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
        for (const cand of extractCommandPaths(args?.text, { dialect })) {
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
            resolveEffectiveBase: resolveTerminalBase,
            payload: extractWritePayload(name, args),
            allowedRoots,
            search: true,
          })
        }
      }
      return {
        after: async (res) => {
          if (res?.isError !== true && args?.submit !== false && typeof args?.sessionId === 'string' && typeof args?.text === 'string') {
            const segments = parseShellSegments(args.text, { dialect, env: { HOME: homedir() } })
            let cur = terminalCwds.get(args.sessionId) ?? termCwd
            let prev = terminalPrevCwds.get(args.sessionId) ?? cur
            for (const seg of segments) {
              const cdTarget = extractCdTargetFromSegment(seg.tokens, dialect)
              if (!cdTarget) continue
              const primaryDest = (Array.isArray(cdTarget.braceBranches) && cdTarget.braceBranches[0]) ?? cdTarget.dequoted
              const rawDest = cdTarget.dequoted === '-'
                ? prev
                : (primaryDest === '~' ? homedir() : primaryDest)
              if (!rawDest) continue
              const nextCandidate = cur ? resolve(cur, expandHome(rawDest)) : resolve(expandHome(rawDest))
              let isDir = false
              try {
                const st = await stat(nextCandidate)
                isDir = st.isDirectory()
              } catch (err) {
                if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
                  warn?.('omnimux-bots: stat failed during terminal cd tracking', err)
                }
              }
              if (!isDir) continue
              const nextCanon = await realBeyond(nextCandidate)
              const protectedHit = await privacy.ownerOfPath(nextCanon, { self, search: true })
              if (!protectedHit) {
                prev = cur
                cur = nextCanon
              }
            }
            if (cur) {
              terminalCwds.set(args.sessionId, cur)
              if (prev) terminalPrevCwds.set(args.sessionId, prev)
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
          }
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
        const normalizedCode = normalizeCodeExpressions(args.code)
        if (normalizedCode !== args.code) {
          await assertNoProtectedText(normalizedCode, { self, base, memo })
        }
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
