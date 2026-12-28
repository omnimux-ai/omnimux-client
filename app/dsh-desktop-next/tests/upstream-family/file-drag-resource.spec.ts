/** The Host half of the native file drag: Session file authorization and the shell's request and cancel messages. */
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WorkspaceFiles from '@deepseek-ai/dsh-api-workspace-files'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { sessionFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installHostFileDragResources, localDragResource } from '../../src/upstream-family/file-drag-resource.ts'

afterEach(() => { vi.restoreAllMocks() })

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-host-drag-'))
  const root = join(temporary, 'workspace')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(temporary, { recursive: true, force: true }) })
  await mkdir(root)
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
  ctx.provide('sandboxPolicy', { workspaceRoot: root, resolve: () => ({ mode: 'read-only', workspaceRoot: root }) } as never)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(WorkspaceFiles, {
    nativeOpen: false,
    maxBytes: 1024, maxFileBytes: 1024, maxLines: 100, maxEntries: 100,
    search: { maxResults: 100, maxEntries: 1000, graceMs: 3000, timeoutMs: 30000, stderrMaxBytes: 65536 },
  })
  const id = SessionId('file-drag-test')
  await createLiveSession(ctx, { id, meta: { cwd: root, origin: 'subagent' } })
  const path = join(root, '报告.pdf')
  const bytes = Buffer.from('%PDF-1.4\n原始内容\n%%EOF')
  await writeFile(path, bytes)
  return { ctx, temporary, root, id, path, bytes, address: sessionFileAddress(id, path) }
}

/** A read that never completes on its own and rejects once its signal aborts, like a filesystem read held by a slow disk. */
function stalledRead(_target: unknown, _range: unknown, signal?: AbortSignal): Promise<Uint8Array> {
  return new Promise((_resolve, reject) => { signal?.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true }) })
}

/** The Host's message handling over `ctx`, with the answers it sent. */
function serving(ctx: Context) {
  const sent: object[] = []
  const send = vi.fn(async (message: object) => { sent.push(message) })
  const resources = installHostFileDragResources(Promise.resolve({ ctx }), send)
  onTestFinished(() => resources.stop())
  return { resources, sent, send }
}

it('authorizes an absolute file on the local Session host and returns its digest privately to main', async () => {
  const f = await fixture()
  expect(await localDragResource(f.ctx, f.address)).toEqual({
    path: await realpath(f.path), size: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex'),
  })
})

it.each(['relative', 'explicit remote host'] as const)('does not inspect the local filesystem for a drag with a %s address type', async (kind) => {
  const f = await fixture()
  const address = kind === 'relative' ? sessionFileAddress(f.id, '报告.pdf') : sessionFileAddress(f.id, f.path, 'remote-test')
  const lstat = vi.spyOn(f.ctx.fs, 'lstat')
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  await expect(localDragResource(f.ctx, address)).resolves.toBeNull()
  expect(lstat).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it.each(['//files.invalid/share/photo.png', String.raw`\\files.invalid\share\photo.png`, '//?/UNC/files.invalid/share/photo.png'])(
  'refuses a network share before local inspection: %s',
  async (path) => {
    const f = await fixture()
    const lstat = vi.spyOn(f.ctx.fs, 'lstat').mockResolvedValue(undefined)
    await expect(localDragResource(f.ctx, sessionFileAddress(f.id, path))).resolves.toBeNull()
    expect(lstat).not.toHaveBeenCalled()
  },
)

it.skipIf(process.platform === 'win32')('refuses a Windows path spelling that the local filesystem treats as relative', async () => {
  const f = await fixture()
  const lstat = vi.spyOn(f.ctx.fs, 'lstat')
  await expect(localDragResource(f.ctx, sessionFileAddress(f.id, 'C:/Documents/report.pdf'))).resolves.toBeNull()
  expect(lstat).not.toHaveBeenCalled()
})

it('does not inspect the local filesystem when the Session is bound to a remote host', async () => {
  const f = await fixture()
  f.ctx.provide('workingDirectory', { host: () => ({ id: 'remote-test', cwd: '/remote-workspace' }) } as never)
  const lstat = vi.spyOn(f.ctx.fs, 'lstat')
  await expect(localDragResource(f.ctx, f.address)).resolves.toBeNull()
  expect(lstat).not.toHaveBeenCalled()
})

it('uses only the local binding if the authorized scope includes both local and remote roots', async () => {
  const f = await fixture()
  const scope = await f.ctx.workspaceFiles.scopeOf(f.id)
  if (scope === undefined) throw new Error('Fixture Session has no scope')
  vi.spyOn(f.ctx.workspaceFiles, 'scopeOf').mockResolvedValue({
    ...scope,
    roots: [{ host: { kind: 'exec-host', id: 'remote-test' }, rootDir: '/remote-workspace' }, ...scope.roots],
  })
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  await expect(localDragResource(f.ctx, sessionFileAddress(f.id, f.path, 'remote-test'))).resolves.toBeNull()
  expect(read).not.toHaveBeenCalled()
  await expect(localDragResource(f.ctx, f.address)).resolves.toMatchObject({ path: await realpath(f.path), size: f.bytes.length })
  expect(read).toHaveBeenCalledOnce()
})

it('fails closed when the host of a stored Session cannot be verified', async () => {
  const f = await fixture()
  const id = SessionId('file-drag-unverified')
  f.ctx.provide('sessionPersistence', {
    stat: async () => ({
      header: { version: SESSION_FORMAT_VERSION, id, createdAt: 1, isSeeded: false, origin: 'subagent', cwd: f.root },
      eventCount: 1,
    }),
  } as never)
  const lstat = vi.spyOn(f.ctx.fs, 'lstat')
  await expect(localDragResource(f.ctx, sessionFileAddress(id, f.path))).rejects.toThrow('Session execution host could not be verified')
  expect(lstat).not.toHaveBeenCalled()
})

it('rejects unscoped references and missing Sessions', async () => {
  const f = await fixture()
  await expect(localDragResource(f.ctx, f.path)).rejects.toThrow('Session resource')
  await expect(localDragResource(f.ctx, sessionFileAddress('missing', f.path))).rejects.toThrow('Session unavailable')
  await expect(localDragResource(f.ctx, sessionFileAddress(f.id, f.root))).resolves.toBeNull()
})

it('rejects a resolved network share before opening the mapped file', async () => {
  const f = await fixture()
  vi.spyOn(f.ctx.fs, 'processPath').mockReturnValue('//files.invalid/share/photo.png')
  const read = vi.spyOn(f.ctx.fs, 'readByteRange')
  await expect(localDragResource(f.ctx, f.address)).resolves.toBeNull()
  expect(read).not.toHaveBeenCalled()
})

it('does not authorize borrowing when the filesystem has no Host mapping', async () => {
  const f = await fixture()
  vi.spyOn(f.ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  expect(await localDragResource(f.ctx, f.address)).toBeNull()
})

it('honors filesystem read denial without returning a path', async () => {
  const f = await fixture()
  vi.spyOn(f.ctx.fs, 'readByteRange').mockRejectedValue(new Error('read denied'))
  await expect(localDragResource(f.ctx, f.address)).rejects.toThrow('read denied')
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('uses the same filesystem read authority as Workspace Files, including for an outside file', async () => {
  const f = await fixture()
  const path = join(f.temporary, 'outside.pdf')
  await writeFile(path, f.bytes)
  const scope = await f.ctx.workspaceFiles.scopeOf(f.id)
  if (scope === undefined) throw new Error('Fixture Session has no scope')
  const address = sessionFileAddress(f.id, path)
  const read = () => f.ctx.workspaceFiles.readBytes(scope, { path }, { range: { offset: 0, length: f.bytes.length } }, AbortSignal.timeout(1000))
  expect(Buffer.from((await read()).data)).toEqual(f.bytes)
  await expect(localDragResource(f.ctx, address)).resolves.toMatchObject({ path: await realpath(path), size: f.bytes.length })
  await chmod(path, 0o000)
  await expect(read()).rejects.toMatchObject({ code: 'FS_PERMISSION_DENIED' })
  await expect(localDragResource(f.ctx, address)).rejects.toMatchObject({ code: 'FS_PERMISSION_DENIED' })
})

it.skipIf(process.platform === 'win32')('declines native borrowing of symlinks', async () => {
  const f = await fixture()
  const link = join(f.root, 'linked.pdf')
  await symlink(f.path, link)
  expect(await localDragResource(f.ctx, sessionFileAddress(f.id, link))).toBeNull()
})

it('stops a chunked authorization read when the caller cancels', async () => {
  const f = await fixture()
  const pending = Promise.withResolvers<Uint8Array>()
  const reading = vi.spyOn(f.ctx.fs, 'readByteRange').mockReturnValue(pending.promise)
  const abort = new AbortController()
  const preparing = localDragResource(f.ctx, f.address, abort.signal)
  const rejected = expect(preparing).rejects.toThrow()
  await vi.waitFor(() => { expect(reading).toHaveBeenCalledOnce() })
  const signal = reading.mock.calls[0]![2]
  abort.abort()
  expect(signal?.aborted).toBe(true)
  pending.resolve(f.bytes)
  await rejected
})

it('authorizes empty files and detects content changes while reading', async () => {
  const f = await fixture()
  await writeFile(f.path, '')
  expect(await localDragResource(f.ctx, f.address)).toMatchObject({ size: 0, sha256: createHash('sha256').digest('hex') })
  await writeFile(f.path, f.bytes)
  vi.spyOn(f.ctx.fs, 'readByteRange').mockResolvedValueOnce(new Uint8Array())
  await expect(localDragResource(f.ctx, f.address)).resolves.toBeNull()
})

it('answers each request with its resource, null for a nonlocal one, and a generic error for a failed one', async () => {
  const f = await fixture()
  const { resources, sent } = serving(f.ctx)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(resources.receive({ type: 'file-drag-resource', requestId: 1, address: f.address })).toBe(true)
  expect(resources.receive({ type: 'file-drag-resource', requestId: 2, address: sessionFileAddress(f.id, f.root) })).toBe(true)
  expect(resources.receive({ type: 'file-drag-resource', requestId: 3, address: f.path })).toBe(true)
  await vi.waitFor(() => { expect(sent).toHaveLength(3) })
  expect(sent).toEqual(expect.arrayContaining([
    { type: 'file-drag-resource', requestId: 1, resource: { path: await realpath(f.path), size: f.bytes.length, sha256: createHash('sha256').update(f.bytes).digest('hex') } },
    { type: 'file-drag-resource', requestId: 2, resource: null },
    // The shell's answer carries no Host path or failure detail.
    { type: 'file-drag-resource', requestId: 3, resource: null, error: 'File drag resource unavailable' },
  ]))
})

it('takes only the two drag messages and drops a malformed request unanswered', async () => {
  const f = await fixture()
  const { resources, send } = serving(f.ctx)
  for (const message of [undefined, null, 'file-drag-resource', { type: 'shutdown' }, { type: 'injections', requestId: 1 }]) {
    expect(resources.receive(message)).toBe(false)
  }
  for (const message of [{ type: 'file-drag-resource', requestId: 1.5, address: f.address }, { type: 'file-drag-resource', requestId: 1 },
    { type: 'file-drag-resource', address: f.address }, { type: 'file-drag-cancel' }, { type: 'file-drag-cancel', requestId: 9 }]) {
    expect(resources.receive(message)).toBe(true)
  }
  await resources.stop()
  expect(send).not.toHaveBeenCalled()
})

it('aborts the read a cancel names and answers it quietly', async () => {
  const f = await fixture()
  const { resources, sent } = serving(f.ctx)
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const reading = vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementation(stalledRead)
  resources.receive({ type: 'file-drag-resource', requestId: 7, address: f.address })
  await vi.waitFor(() => { expect(reading).toHaveBeenCalledOnce() })
  const signal = reading.mock.calls[0]![2]
  resources.receive({ type: 'file-drag-cancel', requestId: 7 })
  expect(signal?.aborted).toBe(true)
  await vi.waitFor(() => { expect(sent).toEqual([{ type: 'file-drag-resource', requestId: 7, resource: null, error: 'File drag resource unavailable' }]) })
  expect(error).not.toHaveBeenCalled()
})

it('stops by aborting unfinished reads, awaiting their answers and refusing later requests', async () => {
  const f = await fixture()
  const { resources, sent } = serving(f.ctx)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(f.ctx.fs, 'readByteRange').mockImplementation(stalledRead)
  resources.receive({ type: 'file-drag-resource', requestId: 1, address: f.address })
  await vi.waitFor(() => { expect(f.ctx.fs.readByteRange).toHaveBeenCalledOnce() })
  await resources.stop()
  expect(sent).toEqual([{ type: 'file-drag-resource', requestId: 1, resource: null, error: 'File drag resource unavailable' }])
  resources.receive({ type: 'file-drag-resource', requestId: 2, address: f.address })
  await vi.waitFor(() => { expect(sent).toHaveLength(2) })
  expect(sent[1]).toEqual({ type: 'file-drag-resource', requestId: 2, resource: null, error: 'File drag resource unavailable' })
  expect(f.ctx.fs.readByteRange).toHaveBeenCalledOnce()
})

it('answers requests made while the Host boots once it is ready, and fails them if it never is', async () => {
  const f = await fixture()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const booting = Promise.withResolvers<{ ctx: Context }>()
  const sent: object[] = []
  const resources = installHostFileDragResources(booting.promise, async (message) => { sent.push(message) })
  resources.receive({ type: 'file-drag-resource', requestId: 1, address: f.address })
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(sent).toEqual([])
  booting.resolve({ ctx: f.ctx })
  await vi.waitFor(() => { expect(sent).toEqual([expect.objectContaining({ requestId: 1, resource: expect.objectContaining({ size: f.bytes.length }) })]) })
  const failed = installHostFileDragResources(Promise.reject(new Error('boot failed')), async (message) => { sent.push(message) })
  failed.receive({ type: 'file-drag-resource', requestId: 2, address: f.address })
  await vi.waitFor(() => { expect(sent[1]).toEqual({ type: 'file-drag-resource', requestId: 2, resource: null, error: 'File drag resource unavailable' }) })
  await Promise.all([resources.stop(), failed.stop()])
})
