/**
 * Bounded, symlink-safe AGENTS.md discovery and clipping helper for Bot memory.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { realBeyond, within } from './folders.js'

export const DSH_AGENTS_FILE_MAX_BYTES = 1_048_576

const HEADING_LINE_RE = /^#{1,3}\s+\S/
const AGENTS_READ_BYTE_CAP = 63_488
const MAX_DIR_DEPTH = 16
const NOFOLLOW_RDONLY_FLAGS = fs.constants.O_RDONLY
  | (fs.constants.O_NOFOLLOW ?? 0)
  | (process.platform === 'win32' ? 0 : (fs.constants.O_NONBLOCK ?? 0))

const BLOCKED_STATUS = Object.freeze({ status: 'blocked' })
const makeMissing = realFolder => ({ status: 'missing', realFolder })
const makeOversized = size => ({ status: 'oversized', size })

const logDebug = (detail, cause) => {
  if (process.env.OMNIMUX_DEBUG_MEMORY) console.debug(`omnimux-bots[agents-context]: ${detail}`, cause?.message ?? cause)
}

const attemptSync = (fn, detail, fallback) => {
  try { return fn() } catch (err) { logDebug(detail, err); return fallback }
}

const attemptAsync = (fn, detail, fallback) => Promise.resolve().then(fn).catch((err) => {
  logDebug(detail, err)
  return fallback
})

const capUtf8Bytes = (raw, maxBytes) => {
  const encoded = Buffer.from(raw, 'utf8')
  if (encoded.length <= maxBytes) return raw
  const sliced = encoded.subarray(0, maxBytes).toString('utf8')
  return sliced.endsWith('\uFFFD') ? sliced.slice(0, -1) : sliced
}

const dropSplitSurrogate = (str, trailing = true) => {
  if (!str) return str
  if (trailing) {
    const code = str.charCodeAt(str.length - 1)
    return code >= 0xd800 && code <= 0xdbff ? str.slice(0, -1) : str
  }
  const code = str.charCodeAt(0)
  return code >= 0xdc00 && code <= 0xdfff ? str.slice(1) : str
}

const collectHeadings = (source) => {
  const headings = []
  for (let pos = 0; pos <= source.length; ) {
    const nextNl = source.indexOf('\n', pos)
    const lineEnd = nextNl === -1 ? source.length : nextNl
    const row = source.slice(pos, lineEnd)
    if (HEADING_LINE_RE.test(row)) headings.push(row)
    if (nextNl === -1) return headings
    pos = nextNl + 1
  }
  return headings
}

const renderHeadingOutline = (headings, limit) => {
  if (headings.length === 0 || limit <= 0) return ''
  const lines = []
  let size = 0
  for (let i = 0; i < headings.length; i += 1) {
    const entry = headings[i]
    const added = (lines.length > 0 ? 1 : 0) + entry.length
    if (size + added > limit) {
      const note = `... (+${headings.length - i} more headings)`
      if (size + (lines.length > 0 ? 1 : 0) + note.length <= limit) lines.push(note)
      return lines.join('\n')
    }
    lines.push(entry)
    size += added
  }
  return lines.join('\n')
}

export function clipAgentsMarkdown(markdown, maxChars = 12_000) {
  if (typeof markdown !== 'string') return ''
  const trimmed = markdown.trim()
  if (trimmed === '') return ''
  const limit = Number.isFinite(maxChars) ? Math.floor(maxChars) : 0
  if (limit <= 0) return ''
  if (trimmed.length <= limit) return trimmed

  const ellipsis = ' [...]'
  if (limit <= ellipsis.length + 12) {
    return `${dropSplitSurrogate(trimmed.slice(0, Math.max(0, limit - ellipsis.length)), true)}${ellipsis}`.trim()
  }

  const outline = renderHeadingOutline(collectHeadings(trimmed), Math.floor(limit * 0.3))
  const contentCap = limit - (outline ? outline.length + 32 : 16)
  if (contentCap < 64) return `${dropSplitSurrogate(trimmed.slice(0, limit - ellipsis.length), true)}${ellipsis}`

  const leadCap = Math.floor(contentCap * 0.65)
  const lead = dropSplitSurrogate(trimmed.slice(0, leadCap), true).trimEnd()
  const tail = dropSplitSurrogate(trimmed.slice(trimmed.length - (contentCap - leadCap)), false).trimStart()
  const omitted = Math.max(1, trimmed.length - lead.length - tail.length)

  const parts = outline
    ? [`<!-- AGENTS.md outline -->\n${outline}`, `${lead}\n\n... [${omitted} chars omitted] ...\n\n${tail}`]
    : [`${lead}\n\n... [${omitted} chars omitted] ...\n\n${tail}`]
  const combined = parts.join('\n\n')
  return combined.length <= limit
    ? combined
    : `${dropSplitSurrogate(combined.slice(0, limit - ellipsis.length), true)}${ellipsis}`
}

const folderIsBlocked = async (rt, targetPath, botId) => {
  const insideData = attemptSync(() => rt?.inData?.(targetPath) === true, 'inData threw', true)
  if (insideData) return true
  if (typeof rt?.isPrivatePathBlocked !== 'function') return false
  return attemptAsync(async () => (await rt.isPrivatePathBlocked(targetPath, botId)) === true, 'isPrivatePathBlocked threw', true)
}

const statNoFollow = target => fsp.lstat(target).then(
  stat => ({ ok: true, stat }),
  err => ({ ok: false, err }),
)

const verifyTargetPath = async (folder, rt, botId) => {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return BLOCKED_STATUS
  const safeFolder = await attemptAsync(() => realBeyond(folder), 'realBeyond rejected', null)
  if (typeof safeFolder !== 'string' || !path.isAbsolute(safeFolder)) return BLOCKED_STATUS
  if (await folderIsBlocked(rt, safeFolder, botId)) return BLOCKED_STATUS

  const candidate = path.join(safeFolder, 'AGENTS.md')
  const preLstat = await statNoFollow(candidate)
  if (!preLstat.ok) return preLstat.err?.code === 'ENOENT' ? makeMissing(safeFolder) : BLOCKED_STATUS
  if (preLstat.stat.isSymbolicLink() || !preLstat.stat.isFile()) return BLOCKED_STATUS

  const resolvedFile = await attemptAsync(() => fsp.realpath(candidate), 'realpath failed', null)
  if (!resolvedFile || !within(resolvedFile, safeFolder)) return BLOCKED_STATUS
  if (await folderIsBlocked(rt, resolvedFile, botId)) return BLOCKED_STATUS

  const postLstat = await statNoFollow(resolvedFile)
  if (!postLstat.ok || postLstat.stat.isSymbolicLink() || !postLstat.stat.isFile()) return BLOCKED_STATUS
  return { status: 'ok', realFolder: safeFolder, realTarget: resolvedFile, dev: postLstat.stat.dev, ino: postLstat.stat.ino }
}

const readHandleBytes = async (fd, plannedSize) => {
  const buf = Buffer.alloc(plannedSize)
  let position = 0
  while (position < plannedSize) {
    const chunk = await fd.read(buf, position, plannedSize - position, position)
    if (chunk.bytesRead <= 0) return buf.subarray(0, position)
    position += chunk.bytesRead
  }
  return buf.subarray(0, position)
}

export const readAgentsFileStatus = async (folder, opts = {}) => {
  const maxReadBytes = opts.maxReadBytes ?? AGENTS_READ_BYTE_CAP
  const maxFileBytes = opts.maxFileBytes ?? DSH_AGENTS_FILE_MAX_BYTES
  const { scrub, rt, botId } = opts

  const verified = await verifyTargetPath(folder, rt, botId)
  if (verified.status !== 'ok') return verified

  let fd
  try {
    fd = await fsp.open(verified.realTarget, NOFOLLOW_RDONLY_FLAGS)
    const info = await fd.stat()
    if (!info.isFile()) return BLOCKED_STATUS
    if (verified.ino !== 0 && (info.dev !== verified.dev || info.ino !== verified.ino)) return BLOCKED_STATUS
    const liveReal = await attemptAsync(() => fsp.realpath(path.join(verified.realFolder, 'AGENTS.md')), 'post-open realpath failed', null)
    if (liveReal !== verified.realTarget) return BLOCKED_STATUS
    if (info.size > maxFileBytes || maxReadBytes <= 0) return makeOversized(info.size)
    if (info.size === 0) return { status: 'ok', text: '', size: 0, realFolder: verified.realFolder, realTarget: verified.realTarget }

    const hasScrub = typeof scrub === 'function'
    const bytes = await readHandleBytes(fd, hasScrub ? info.size : Math.min(info.size, maxReadBytes))
    if (bytes.length === 0) return { status: 'ok', text: '', size: info.size, realFolder: verified.realFolder, realTarget: verified.realTarget }
    let decoded = bytes.toString('utf8')
    if (hasScrub) {
      decoded = capUtf8Bytes(String(scrub(decoded) ?? ''), maxReadBytes)
    } else if (bytes.length === maxReadBytes && info.size > maxReadBytes && decoded.endsWith('\uFFFD')) {
      decoded = decoded.slice(0, -1)
    }
    return { status: 'ok', text: decoded, size: info.size, realFolder: verified.realFolder, realTarget: verified.realTarget }
  } catch (err) {
    return err?.code === 'ENOENT' ? makeMissing(verified.realFolder) : BLOCKED_STATUS
  } finally {
    await fd?.close().catch(err => logDebug('closing AGENTS.md descriptor failed', err))
  }
}

export const readAgentsFileBounded = async (folder, opts = {}) => {
  const outcome = await readAgentsFileStatus(folder, opts)
  if (outcome.status === 'ok') return outcome.text
}

export const readAgentsContext = async (folder, opts = {}) => {
  const maxChars = opts.maxChars ?? 12_000
  const body = await readAgentsFileBounded(folder, opts)
  if (body === undefined) return
  const clipped = clipAgentsMarkdown(body, maxChars)
  if (clipped.length > 0) return clipped
}

export const hashAgentsFile = async (folder, opts = {}) => {
  const body = await readAgentsFileBounded(folder, opts)
  return body === undefined || body.trim() === '' ? '' : crypto.createHash('sha256').update(body).digest('hex').slice(0, 16)
}

const climbToProjectRoot = async (startFolder) => {
  if (typeof startFolder !== 'string' || !path.isAbsolute(startFolder)) return []
  const base = await attemptAsync(() => realBeyond(startFolder), 'climb realBeyond failed', null)
  if (typeof base !== 'string' || !path.isAbsolute(base)) return []

  const trail = []
  let node = base
  for (let step = 0; step < MAX_DIR_DEPTH; step += 1) {
    trail.push(node)
    if ((await statNoFollow(path.join(node, '.git'))).ok) return trail
    const parent = path.dirname(node)
    if (parent === node) return [base]
    node = parent
  }
  return [base]
}

const resolveSessionHandle = (rt, sessionId) => {
  if (typeof sessionId !== 'string' || sessionId === '' || typeof rt?.sessionFolder !== 'function') return null
  return rt.ctx?.sessions?.get?.(sessionId)
    ?? rt.ctx?.agents?.get?.(sessionId)?.session
    ?? rt.ctx?.get?.('sessions')?.get?.(sessionId)
    ?? rt.ctx?.get?.('agents')?.get?.(sessionId)?.session
    ?? null
}

const gatherSearchDirectories = async (rt, bot, sessionId) => {
  if (!bot || typeof bot !== 'object') return []
  const roots = []
  const sess = resolveSessionHandle(rt, sessionId)
  if (sess !== null) {
    const liveDir = attemptSync(() => rt.sessionFolder(sess), 'sessionFolder threw', null)
    if (typeof liveDir === 'string' && path.isAbsolute(liveDir)) roots.push(liveDir)
  }
  if (roots.length === 0) {
    if (typeof bot.workDir === 'string' && path.isAbsolute(bot.workDir)) {
      roots.push(bot.workDir)
    } else if (!bot.workDir && bot.private !== true) {
      const teamDir = attemptSync(() => {
        const mapped = typeof rt?.workDirOf === 'function' ? rt.workDirOf({ botId: bot.id }) : null
        return mapped ?? rt?.teamFolder?.() ?? rt?.defaultTeamFolder?.() ?? null
      }, 'teamFolder threw', null)
      if (typeof teamDir === 'string' && path.isAbsolute(teamDir)) roots.push(teamDir)
    }
  }

  const ordered = []
  const visited = new Set()
  for (const rootDir of roots) {
    for (const candidate of await climbToProjectRoot(rootDir)) {
      const resolved = await attemptAsync(() => realBeyond(candidate), 'candidate realBeyond failed', null)
      if (typeof resolved !== 'string' || !path.isAbsolute(resolved) || visited.has(resolved)) continue
      visited.add(resolved)
      const workOk = typeof rt?.workFolder === 'function'
        ? await attemptAsync(async () => { await rt.workFolder(resolved); return true }, 'workFolder blocked candidate', false)
        : true
      if (workOk && !(await folderIsBlocked(rt, resolved, bot.id))) ordered.push(resolved)
    }
  }
  return ordered
}

export const resolveBotAgentsFolder = async (rt, bot, opts = {}) => {
  for (const dir of await gatherSearchDirectories(rt, bot, opts.sessionId)) {
    const outcome = await readAgentsFileStatus(dir, {
      maxReadBytes: opts.maxReadBytes,
      maxFileBytes: opts.maxFileBytes,
      rt,
      botId: bot.id,
    })
    if (outcome.status === 'ok' && outcome.text.trim() !== '') return dir
  }
}

export const resolveBotAgentsContext = async (rt, bot, opts = {}) => {
  const maxChars = opts.maxChars ?? 10_000
  for (const dir of await gatherSearchDirectories(rt, bot, opts.sessionId)) {
    const res = await readAgentsFileStatus(dir, {
      maxReadBytes: opts.maxReadBytes,
      maxFileBytes: opts.maxFileBytes,
      scrub: opts.scrub,
      rt,
      botId: bot.id,
    })
    if (res.status !== 'ok' || res.text.trim() === '') continue
    const summary = clipAgentsMarkdown(res.text, maxChars)
    if (summary === '') continue
    const hash = crypto.createHash('sha256').update(res.text).digest('hex').slice(0, 16)
    return { folder: dir, text: summary, hash }
  }
}
