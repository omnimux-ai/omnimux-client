/**
 * Path resolution shared by the display tool and the read-redirect policy.
 *
 * `dsh-tool-fs` keeps its own `read-target`/`session-cwd` modules private (its
 * package entry exports only `apply`/`Config`), so the session-cwd rule is
 * restated here rather than imported. Keeping it byte-for-byte compatible
 * matters: a path this plugin resolved differently from `read` would display a
 * different file than the one the model believes it named.
 * @module omnimux-viewer/read-target
 */

import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { FsInfo, FsTarget } from '@deepseek-ai/dsh-fs'
import { canonicalPath } from '@deepseek-ai/dsh-sandbox'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'

/** Matches a `..` component under either separator, anchored to segment boundaries. */
const PARENT_PATH_SEGMENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/

/**
 * The session workspace cwd for this call, or `undefined` when none applies.
 *
 * Non-agent callers get `undefined` on purpose: the fallback belongs to the
 * filesystem provider, not to a tool reading `process.cwd()` at its boundary.
 * @param exec - the tool execution; only its optional `agent` is read.
 * @param requestedPath - the path about to be resolved; parent traversal makes a
 *   symlinked cwd's filesystem identity observable, so the cwd is canonicalized
 *   in exactly that case.
 * @returns the calling agent's session cwd, or `undefined`.
 */
export function sessionCwd(exec: ToolExecution, requestedPath: string): string | undefined {
  const cwd = exec.agent?.session.header.cwd
  if (cwd === undefined || (!PARENT_PATH_SEGMENT.test(cwd) && !PARENT_PATH_SEGMENT.test(requestedPath))) return cwd
  return canonicalPath(cwd)
}

import { homedir } from 'node:os'
import { join } from 'node:path'

const VIRTUAL_MEDIA_PREFIX_RE = /^(?:@|asset:|rival:|\/omnimux-workflow\/|\/omnimux\/api\/media\/file\?)/i
const LOCAL_AT_PATH_RE = /^@(?:"(\/(?:[^"\r\n\0]+)|~[\\/](?:[^"\r\n\0]+)|[A-Za-z]:[\\/](?:[^"\r\n\0]+))"|(\/(?:[^\s'"`<>\r\n\0]+)|~[\\/](?:[^\s'"`<>\r\n\0]+)|[A-Za-z]:[\\/](?:[^\s'"`<>\r\n\0]+)))$/

function unwrapLocalAtPath(raw: string): string | null {
  const match = LOCAL_AT_PATH_RE.exec(raw)
  if (!match) return null
  const inner = match[1] ?? match[2] ?? ''
  if (!inner || inner.includes('\0')) return null
  if (inner.startsWith('~/') || inner.startsWith('~\\')) {
    return join(homedir(), inner.slice(2))
  }
  return inner
}

/**
 * Resolve a model-supplied path (or OmniMux virtual media reference), observe
 * absence, and require a regular file.
 * @param ctx - the plugin context supplying `fs`, optional `mediaResolver`, and the observation event.
 * @param exec - the current execution, for session cwd and cancellation.
 * @param requestedPath - the raw path or virtual reference the model supplied.
 * @returns the resolved target and its single stat result.
 * @throws {FsError} when the path is absent or is not a regular file.
 */
export async function resolveDisplayTarget(
  ctx: Context,
  exec: ToolExecution,
  requestedPath: string,
): Promise<{ target: FsTarget; info: FsInfo }> {
  let effectivePath = requestedPath
  const trimmed = typeof requestedPath === 'string' ? requestedPath.trim() : ''
  if (trimmed && VIRTUAL_MEDIA_PREFIX_RE.test(trimmed)) {
    const resolver = ctx.get?.('mediaResolver') as
      | { resolveReference?: (ref: string, auth?: { sessionId?: string }, signal?: AbortSignal) => Promise<{ ok: boolean; path?: string; unwrappedPath?: string; reason?: string; message?: string }> }
      | undefined
    if (resolver && typeof resolver.resolveReference === 'function') {
      const res = await resolver.resolveReference(trimmed, { sessionId: exec.agent?.session?.id }, exec.signal)
      if (res?.ok && typeof res.path === 'string' && res.path) {
        effectivePath = res.path
      } else if (res?.reason === 'not-managed' && typeof res.unwrappedPath === 'string' && res.unwrappedPath) {
        effectivePath = res.unwrappedPath
      } else {
        throw new FsError(res?.message || `cannot display "${trimmed}": not found`, 'FS_NOT_FOUND')
      }
    } else {
      const unwrapped = unwrapLocalAtPath(trimmed)
      if (unwrapped !== null) {
        effectivePath = unwrapped
      } else if (trimmed.startsWith('@') || trimmed.startsWith('asset:') || trimmed.startsWith('rival:')) {
        throw new FsError(`cannot display "${trimmed}": not found`, 'FS_NOT_FOUND')
      }
    }
  }
  const cwd = sessionCwd(exec, effectivePath)
  const target = await ctx.fs.resolve(effectivePath, {
    ...cwd === undefined ? {} : { cwd },
    signal: exec.signal,
  })
  const info = await ctx.fs.stat(target, exec.signal)
  if (info === undefined) {
    ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
    throw new FsError(`cannot display "${target.displayPath}": not found`, 'FS_NOT_FOUND')
  }
  if (info.type !== 'file') {
    throw new FsError(`cannot display "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
  }
  return { target, info }
}
