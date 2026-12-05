import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { BrowserHostApi, HostRpcCall, HostRpcResult } from '../src/host-api.ts'
import { withSessionWorkspace } from '../src/session-workspace.ts'

const WORKSPACE_ID = 'workspace-browser'
const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function tempWorkspacePath(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-browser-workspace-'))
  dirs.push(root)
  return join(root, 'browser-sessions')
}

function request(payload: Record<string, unknown> = {}, rpcId = 'session-rpc'): HostRpcCall {
  return {
    rpcId,
    method: 'session.create',
    payload,
    signal: new AbortController().signal,
  }
}

function apiHarness(workspaceCreate?: (call: HostRpcCall) => Promise<HostRpcResult>) {
  const sessionCreate = vi.fn(async (): Promise<HostRpcResult> => ({
    ok: true, value: { sessionId: 'session-browser' },
  }))
  const call = vi.fn(async (input: HostRpcCall): Promise<HostRpcResult> => {
    if (input.method === 'session.create') return sessionCreate(input)
    if (input.method === 'workspace.create' && workspaceCreate !== undefined) return workspaceCreate(input)
    return { ok: false, error: { code: 'not-found', message: 'workspace API is unavailable', details: {} } }
  })
  const api: BrowserHostApi = {
    call,
    async *events() {},
    respond: async () => ({ accepted: false }),
  }
  return { api, call, sessionCreate }
}

function workspaceSuccess(inspect?: (path: string) => Promise<void>) {
  return vi.fn(async (call: HostRpcCall): Promise<HostRpcResult> => {
    const path = (call.payload as { path: string }).path
    await inspect?.(path)
    return {
      ok: true,
      value: {
        created: true,
        workspace: { workspaceId: WORKSPACE_ID, path, title: 'browser-sessions', sessionIds: [] },
      },
    }
  })
}

describe('withSessionWorkspace', () => {
  it('preserves explicit session locations alongside generated implicit creation requests (#535)', async () => {
    // For parallel session creations mixing explicit directories or workspace IDs with implicit requests, only implicit requests use a single shared default workspace.
    const requestKinds = fc.array(fc.constantFrom('cwd', 'workspace', 'implicit', 'blank-cwd'), { minLength: 1, maxLength: 6 })
    await fc.assert(fc.asyncProperty(requestKinds, async (kinds) => {
      const workspacePath = await tempWorkspacePath()
      const workspaceCreate = workspaceSuccess()
      const { api, sessionCreate } = apiHarness(workspaceCreate)
      const wrapped = withSessionWorkspace(api, workspacePath, vi.fn())
      const calls = kinds.map((kind, i) => {
        const sessionId = `session-${i}`
        const payloads = {
          cwd: { sessionId, cwd: `/workspace/example/project-${i}` },
          workspace: { sessionId, workspaceId: `workspace-${i}` },
          implicit: { sessionId },
          'blank-cwd': { sessionId, cwd: '  ' },
        }
        return request(payloads[kind], `create-${i}`)
      })
      await Promise.all(calls.map((call) => wrapped.call(call)))

      expect(workspaceCreate).toHaveBeenCalledTimes(Number(kinds.some((kind) => kind === 'implicit' || kind === 'blank-cwd')))
      expect(sessionCreate).toHaveBeenCalledTimes(calls.length)
      for (const [i, original] of calls.entries()) {
        const expected = kinds[i] === 'cwd' || kinds[i] === 'workspace'
          ? original
          : { ...original, payload: { sessionId: `session-${i}`, workspaceId: WORKSPACE_ID } }
        expect(sessionCreate).toHaveBeenCalledWith(expected)
      }
    }), { seed: 535, numRuns: 16, examples: [[['cwd', 'implicit', 'blank-cwd']]] })
  })

  it('creates one cached workspace and injects its id into implicit Session creation', async () => {
    const workspacePath = await tempWorkspacePath()
    const workspaceCreate = workspaceSuccess(async (path) => {
      expect((await stat(path)).isDirectory()).toBe(true)
    })
    const { api, sessionCreate } = apiHarness(workspaceCreate)
    const warn = vi.fn()
    const wrapped = withSessionWorkspace(api, workspacePath, warn)

    await Promise.all([
      wrapped.call(request({ cwd: '   ', sessionId: 'session-chosen' }, 'first')),
      wrapped.call(request({}, 'second')),
    ])

    expect(workspaceCreate).toHaveBeenCalledOnce()
    expect(workspaceCreate).toHaveBeenCalledWith(expect.objectContaining({
      method: 'workspace.create', payload: { path: workspacePath },
    }))
    expect(sessionCreate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      rpcId: 'first', payload: { sessionId: 'session-chosen', workspaceId: WORKSPACE_ID },
    }))
    expect(sessionCreate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      rpcId: 'second', payload: { workspaceId: WORKSPACE_ID },
    }))
    expect(warn).not.toHaveBeenCalled()
  })

  it('preserves an explicit non-empty cwd without injecting the default workspaceId', async () => {
    const workspacePath = await tempWorkspacePath()
    const workspaceCreate = workspaceSuccess()
    const { api, sessionCreate } = apiHarness(workspaceCreate)
    const wrapped = withSessionWorkspace(api, workspacePath, vi.fn())
    const original = request({ cwd: '/workspace/example/project', sessionId: 'session-explicit-cwd' })

    await wrapped.call(original)

    expect(sessionCreate).toHaveBeenCalledWith(original)
    expect(workspaceCreate).not.toHaveBeenCalled()
  })

  it('passes an explicit workspace id through without preparing the configured workspace', async () => {
    const workspacePath = await tempWorkspacePath()
    const workspaceCreate = workspaceSuccess()
    const { api, sessionCreate } = apiHarness(workspaceCreate)
    const wrapped = withSessionWorkspace(api, workspacePath, vi.fn())
    const original = request({ workspaceId: 'workspace-explicit' })

    await wrapped.call(original)

    expect(sessionCreate).toHaveBeenCalledWith(original)
    expect(workspaceCreate).not.toHaveBeenCalled()
    await expect(stat(workspacePath)).rejects.toThrow()
  })

  it('returns the original API when grouping is opted out', () => {
    const { api } = apiHarness(workspaceSuccess())
    expect(withSessionWorkspace(api, '', vi.fn())).toBe(api)
  })

  it('caches a workspace failure and preserves ungrouped Session creation', async () => {
    const workspacePath = await tempWorkspacePath()
    const workspaceCreate = vi.fn(async (): Promise<HostRpcResult> => ({
      ok: false,
      error: { code: 'internal', message: 'workspace service missing', details: {} },
    }))
    const { api, sessionCreate } = apiHarness(workspaceCreate)
    const warn = vi.fn()
    const wrapped = withSessionWorkspace(api, workspacePath, warn)
    const original = request({ sessionId: 'session-fallback' })

    await wrapped.call(original)
    await wrapped.call(original)

    expect(workspaceCreate).toHaveBeenCalledOnce()
    expect(sessionCreate).toHaveBeenCalledTimes(2)
    expect(sessionCreate).toHaveBeenNthCalledWith(1, original)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('workspace.create failed'))
  })

  it('catches a thrown workspace failure and preserves Session creation', async () => {
    const workspacePath = await tempWorkspacePath()
    const workspaceCreate = vi.fn(async (): Promise<HostRpcResult> => { throw new Error('domain unavailable') })
    const { api, sessionCreate } = apiHarness(workspaceCreate)
    const warn = vi.fn()
    const wrapped = withSessionWorkspace(api, workspacePath, warn)
    const original = request({ sessionId: 'session-fallback' })

    await wrapped.call(original)

    expect(sessionCreate).toHaveBeenCalledWith(original)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('domain unavailable'))
  })
})
