import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ImageAttachmentLimits } from '@deepseek-ai/dsh-attachment'
import type { BrowserHostApi, HostRpcCall, HostRpcResult } from '../src/host-api.ts'
import { withSessionDeferral } from '../src/session-deferral.ts'

function apiHarness() {
  const sessionCreate = vi.fn(async (call: HostRpcCall): Promise<HostRpcResult> => ({
    ok: true,
    value: { sessionId: (call.payload as { sessionId: string }).sessionId },
  }))
  const sessionHistory = vi.fn(async (): Promise<HostRpcResult> => ({
    ok: true,
    value: { events: [{ event: { type: 'user/message' } }], hasMore: false },
  }))
  const sessionPrompt = vi.fn(async (): Promise<HostRpcResult> => ({
    ok: true,
    value: { accepted: true },
  }))
  const call = vi.fn(async (request: HostRpcCall): Promise<HostRpcResult> => {
    if (request.method === 'session.create') return sessionCreate(request)
    if (request.method === 'session.history') return sessionHistory(request)
    if (request.method === 'session.prompt') return sessionPrompt(request)
    return { ok: false, error: { code: 'not-found', message: request.method, details: {} } }
  })
  const api: BrowserHostApi = {
    call,
    async *events() {},
    respond: async () => ({ accepted: false }),
  }
  return { api, call, sessionCreate, sessionHistory, sessionPrompt }
}

function request(method: string, payload: unknown, rpcId = method): HostRpcCall {
  return { rpcId, method, payload, signal: new AbortController().signal }
}

async function provisionalId(api: BrowserHostApi, rpcId = 'create-rpc'): Promise<string> {
  const response = await api.call(request('session.create', {}, rpcId))
  if (!response.ok || typeof (response.value as { sessionId?: unknown }).sessionId !== 'string') {
    throw new Error('provisional create failed')
  }
  return (response.value as { sessionId: string }).sessionId
}

describe('withSessionDeferral', () => {
  afterEach(() => { vi.useRealTimers() })

  it('mints a provisional id without touching the Host', async () => {
    const { api, call } = apiHarness()
    const wrapped = withSessionDeferral(api, true)

    expect(await provisionalId(wrapped)).toMatch(/^session-/)
    expect(call).not.toHaveBeenCalled()
  })

  it('honors an explicit session id', async () => {
    const { api } = apiHarness()
    const wrapped = withSessionDeferral(api, true)

    await expect(wrapped.call(request('session.create', { sessionId: 'session-fixed' })))
      .resolves.toEqual({ ok: true, value: { sessionId: 'session-fixed' } })
  })

  it('serves provisional history locally and passes real history through', async () => {
    const { api, sessionHistory } = apiHarness()
    const wrapped = withSessionDeferral(api, true)
    const id = await provisionalId(wrapped)

    await expect(wrapped.call(request('session.history', { sessionId: id })))
      .resolves.toEqual({ ok: true, value: { provisional: true, events: [], hasMore: false } })
    expect(sessionHistory).not.toHaveBeenCalled()

    await wrapped.call(request('session.history', { sessionId: 'session-real' }))
    expect(sessionHistory).toHaveBeenCalledOnce()
  })

  it('projects image limits before materialization', async () => {
    const { api } = apiHarness()
    const limits: ImageAttachmentLimits = {
      maxImageBytes: 1024,
      maxImagesPerMessage: 4,
      maxMessageImageBytes: 4096,
      maxImagePixels: 1_000_000,
      maxImageDimension: 1200,
      mediaTypes: ['image/png', 'image/jpeg'],
    }
    const wrapped = withSessionDeferral(api, true, limits)
    const id = await provisionalId(wrapped)

    await expect(wrapped.call(request('session.history', { sessionId: id }))).resolves.toEqual({
      ok: true,
      value: {
        events: [],
        hasMore: false,
        provisional: true,
        projections: { asOfSeq: -1, values: { imageLimits: limits } },
      },
    })
  })

  it('materializes on first prompt and replays the create payload', async () => {
    const { api, sessionCreate, sessionPrompt, sessionHistory } = apiHarness()
    const wrapped = withSessionDeferral(api, true)
    const created = await wrapped.call(request('session.create', { cwd: '/work' }))
    if (!created.ok) throw new Error('create failed')
    const id = (created.value as { sessionId: string }).sessionId
    const prompt = request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: 'Summarize this page.' }],
    }, 'prompt')

    await wrapped.call(prompt)

    expect(sessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      method: 'session.create', payload: { cwd: '/work', sessionId: id },
    }))
    expect(sessionPrompt).toHaveBeenCalledWith(prompt)
    await wrapped.call(request('session.history', { sessionId: id }))
    expect(sessionHistory).toHaveBeenCalledOnce()
  })

  it('deduplicates concurrent prompts into one materialization', async () => {
    const { api, sessionCreate, sessionPrompt } = apiHarness()
    let release: (() => void) | undefined
    sessionCreate.mockImplementationOnce(async (call: HostRpcCall) => {
      await new Promise<void>((resolve) => { release = resolve })
      return { ok: true, value: { sessionId: (call.payload as { sessionId: string }).sessionId } }
    })
    const wrapped = withSessionDeferral(api, true)
    const id = await provisionalId(wrapped)

    const first = wrapped.call(request('session.prompt', { sessionId: id }, 'p1'))
    const second = wrapped.call(request('session.prompt', { sessionId: id }, 'p2'))
    await vi.waitFor(() => { expect(release).toBeDefined() })
    release?.()
    await Promise.all([first, second])

    expect(sessionCreate).toHaveBeenCalledOnce()
    expect(sessionPrompt).toHaveBeenCalledTimes(2)
  })

  it('retains the provisional entry after a business failure and retries', async () => {
    const { api, sessionCreate, sessionPrompt } = apiHarness()
    sessionCreate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'internal', message: 'boom', details: {} },
    })
    const wrapped = withSessionDeferral(api, true)
    const id = await provisionalId(wrapped)

    await expect(wrapped.call(request('session.prompt', { sessionId: id }, 'p1'))).resolves.toEqual({
      ok: false, error: { code: 'internal', message: 'boom', details: {} },
    })
    expect(sessionPrompt).not.toHaveBeenCalled()
    await wrapped.call(request('session.prompt', { sessionId: id }, 'p2'))
    expect(sessionCreate).toHaveBeenCalledTimes(2)
    expect(sessionPrompt).toHaveBeenCalledOnce()
  })

  it('prunes stale provisional entries and returns the original API when disabled', async () => {
    vi.useFakeTimers()
    const { api, sessionHistory } = apiHarness()
    const wrapped = withSessionDeferral(api, true)
    const first = await provisionalId(wrapped, 'c1')
    vi.advanceTimersByTime(31 * 60_000)
    const second = await provisionalId(wrapped, 'c2')

    await wrapped.call(request('session.history', { sessionId: first }))
    await expect(wrapped.call(request('session.history', { sessionId: second }))).resolves.toMatchObject({ ok: true })
    expect(sessionHistory).toHaveBeenCalledOnce()
    expect(withSessionDeferral(api, false)).toBe(api)
  })

  it('refuses empty continue prompts against provisional sessions with provisional-session', async () => {
    const { api, sessionCreate, sessionPrompt } = apiHarness()
    const wrapped = withSessionDeferral(api, true)
    const id = await provisionalId(wrapped)

    await expect(wrapped.call(request('session.prompt', { sessionId: id, mode: 'queue', content: [] }, 'continue'))).resolves.toEqual({
      ok: false,
      error: { code: 'provisional-session', message: 'this session has no generation to continue', details: {} },
    })
    expect(sessionCreate).not.toHaveBeenCalled()
    expect(sessionPrompt).not.toHaveBeenCalled()
  })

  it.each(['business failure', 'exception'])('holds deferred selectModel on %s and retries without recreating the Session', async (kind) => {
    const { api, call, sessionCreate, sessionPrompt, sessionHistory } = apiHarness()
    const original = call.getMockImplementation()!
    const failure = { ok: false as const, error: { code: 'session/model-unavailable', message: 'model unavailable', details: {} } }
    const select = vi.fn<() => Promise<HostRpcResult>>()
    if (kind === 'exception') select.mockRejectedValueOnce(new Error('model unavailable'))
    else select.mockResolvedValueOnce(failure)
    select.mockResolvedValue({ ok: true, value: { selected: { provider: 'p', model: 'chosen' } } })
    call.mockImplementation((req) => (req.method === 'session.selectModel' ? select() : original(req)))
    const wrapped = withSessionDeferral(api, true)
    const id = await provisionalId(wrapped)

    await expect(wrapped.call(request('session.selectModel', { sessionId: id, provider: 'p', model: 'chosen' }))).resolves.toEqual({
      ok: true,
      value: { selected: { provider: 'p', model: 'chosen' } },
    })

    const first = wrapped.call(request('session.prompt', { sessionId: id }, 'first'))
    if (kind === 'exception') await expect(first).rejects.toThrow('model unavailable')
    else await expect(first).resolves.toEqual(failure)
    expect(sessionPrompt).not.toHaveBeenCalled()
    await wrapped.call(request('session.history', { sessionId: id }))
    expect(sessionHistory).toHaveBeenCalledOnce()

    vi.useFakeTimers()
    vi.advanceTimersByTime(31 * 60_000)
    await provisionalId(wrapped, 'another-session')
    await expect(wrapped.call(request('session.prompt', { sessionId: id }, 'retry')))
      .resolves.toEqual({ ok: true, value: { accepted: true } })
    expect(sessionCreate).toHaveBeenCalledOnce()
    expect(select).toHaveBeenCalledTimes(2)
    expect(sessionPrompt).toHaveBeenCalledOnce()
  })
})

// --- Issue #3629 A6: on-demand materialization for the text-generation pin ---

import { createSessionDeferral } from '../src/session-deferral.ts'

describe('createSessionDeferral on-demand materialization', () => {
  it('reports provisional ids and materializes one on demand', async () => {
    const { api, sessionCreate } = apiHarness()
    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const created = await deferral.api.call(request('session.create', { cwd: '/work' }))
    if (!created.ok) throw new Error('create failed')
    const id = (created.value as { sessionId: string }).sessionId

    expect(deferral.isProvisional(id)).toBe(true)
    expect(sessionCreate).not.toHaveBeenCalled()

    await deferral.materialize(id)

    expect(sessionCreate).toHaveBeenCalledWith(expect.objectContaining({
      method: 'session.create', payload: { cwd: '/work', sessionId: id },
    }))
    expect(deferral.isProvisional(id)).toBe(false)
  })

  it('is a no-op for a real session id', async () => {
    const { api, call, sessionCreate } = apiHarness()
    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')

    expect(deferral.isProvisional('session-real')).toBe(false)
    await deferral.materialize('session-real')

    expect(sessionCreate).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })

  it('shares one admission with the prompt path', async () => {
    const { api, sessionCreate, sessionPrompt } = apiHarness()
    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const id = await provisionalId(deferral.api)

    await deferral.materialize(id)
    await deferral.api.call(request('session.prompt', { sessionId: id }, 'prompt'))

    expect(sessionCreate).toHaveBeenCalledOnce()
    expect(sessionPrompt).toHaveBeenCalledOnce()
    expect(deferral.isProvisional(id)).toBe(false)
  })

  it('throws on a failed replay and keeps the entry provisional', async () => {
    const { api, sessionCreate } = apiHarness()
    sessionCreate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'internal', message: 'boom', details: {} },
    })
    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const id = await provisionalId(deferral.api)

    await expect(deferral.materialize(id)).rejects.toThrow(`could not materialize session ${id}: boom`)
    expect(deferral.isProvisional(id)).toBe(true)
  })

  it('returns undefined when deferral is disabled', () => {
    const { api } = apiHarness()
    expect(createSessionDeferral(api, false)).toBeUndefined()
  })

  it('serves provisional session permissions locally and replays chosen preset at materialization', async () => {
    const { api, call, sessionCreate, sessionPrompt } = apiHarness()
    const original = call.getMockImplementation()!
    const catalog = {
      defaultPreset: 'danger-full-access',
      defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'workspace-write', name: 'Workspace' },
        { value: 'danger-full-access', name: 'Full access' },
      ],
    }
    const setPermCalls: Array<unknown> = []
    call.mockImplementation(async (req) => {
      if (req.method === 'permission.catalog') return { ok: true, value: catalog }
      if (req.method === 'session.setPermission') {
        setPermCalls.push(req.payload)
        if (setPermCalls.length === 1) {
          return { ok: false, error: { code: 'internal', message: 'transient perm error', details: {} } }
        }
        return { ok: true, value: { preset: (req.payload as { preset: string }).preset, result: { kind: 'success' } } }
      }
      return original(req)
    })

    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const id = await provisionalId(deferral.api)

    // Provisional permissions are immediately routable without materializing
    await expect(deferral.api.call(request('session.permissions', { sessionId: id }))).resolves.toEqual({
      ok: true,
      value: {
        current: 'danger-full-access',
        routable: true,
        provisional: true,
        options: catalog.options,
        defaultOptions: catalog.defaultOptions,
        defaultPreset: catalog.defaultPreset,
      },
    })
    expect(sessionCreate).not.toHaveBeenCalled()

    // Reject unknown preset
    await expect(deferral.api.call(request('session.setPermission', { sessionId: id, preset: 'bogus' })))
      .resolves.toMatchObject({ ok: false, error: { code: 'bad-request' } })

    // Persist valid choice on provisional session
    await expect(deferral.api.call(request('session.setPermission', { sessionId: id, preset: 'workspace-write' })))
      .resolves.toMatchObject({ ok: true, value: { preset: 'workspace-write' } })
    expect(sessionCreate).not.toHaveBeenCalled()
    expect(setPermCalls).toHaveLength(0)

    await expect(deferral.api.call(request('session.permissions', { sessionId: id })))
      .resolves.toMatchObject({ ok: true, value: { current: 'workspace-write', routable: true, provisional: true } })

    // First prompt creates session and replays permission preset; retries on transient setPermission failure without recreating
    await expect(deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: '/ui-review' }],
    }, 'p1'))).resolves.toEqual({
      ok: false,
      error: { code: 'internal', message: 'transient perm error', details: {} },
    })
    expect(sessionCreate).toHaveBeenCalledOnce()
    expect(sessionPrompt).not.toHaveBeenCalled()

    await expect(deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: '/ui-review' }],
    }, 'p2'))).resolves.toEqual({ ok: true, value: { accepted: true } })
    expect(sessionCreate).toHaveBeenCalledOnce()
    expect(setPermCalls).toEqual([
      { sessionId: id, preset: 'workspace-write' },
      { sessionId: id, preset: 'workspace-write' },
    ])
    expect(sessionPrompt).toHaveBeenCalledOnce()
    expect(deferral.isProvisional(id)).toBe(false)
  })

  it('lists provisional Host skills and provisional commands without materializing', async () => {
    const { api, call, sessionCreate } = apiHarness()
    const listProvisionalSkills = vi.fn(async () => [
      { name: 'ui-review', description: 'Review layout', modelInvocable: true },
      { name: 'team-plan', description: 'Manual workflow', modelInvocable: false },
    ])
    const deferral = createSessionDeferral(api, true, undefined, { listProvisionalSkills })
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const created = await deferral.api.call(request('session.create', { cwd: '/project' }))
    if (!created.ok) throw new Error('create failed')
    const id = (created.value as { sessionId: string }).sessionId

    await expect(deferral.api.call(request('skills.list', { sessionId: id }))).resolves.toEqual({
      ok: true,
      value: {
        provisional: false,
        skills: [
          { name: 'ui-review', description: 'Review layout', modelInvocable: true },
          { name: 'team-plan', description: 'Manual workflow', modelInvocable: false },
        ],
      },
    })
    expect(listProvisionalSkills).toHaveBeenCalledWith({ cwd: '/project' }, expect.any(AbortSignal))

    await expect(deferral.api.call(request('commands.list', { sessionId: id, passive: false }))).resolves.toEqual({
      ok: true,
      value: { commands: [], provisional: true },
    })
    expect(sessionCreate).not.toHaveBeenCalled()
    expect(call).not.toHaveBeenCalled()
  })

  it('forwards session.setPermission when materialization finishes while awaiting catalog', async () => {
    const { api, call, sessionPrompt } = apiHarness()
    const original = call.getMockImplementation()!
    let releaseCatalog!: () => void
    const catalogGate = new Promise<void>((resolve) => { releaseCatalog = resolve })
    const setPermCalls: Array<unknown> = []
    const catalog = {
      defaultPreset: 'danger-full-access',
      defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'workspace-write', name: 'Workspace' },
        { value: 'danger-full-access', name: 'Full access' },
      ],
    }
    call.mockImplementation(async (req) => {
      if (req.method === 'permission.catalog') {
        await catalogGate
        return { ok: true, value: catalog }
      }
      if (req.method === 'session.permissions') {
        return {
          ok: true,
          value: {
            current: 'workspace-write',
            routable: true,
            provisional: false,
            options: catalog.options,
            defaultOptions: catalog.defaultOptions,
            defaultPreset: catalog.defaultPreset,
          },
        }
      }
      if (req.method === 'session.setPermission') {
        setPermCalls.push(req.payload)
        return { ok: true, value: { preset: (req.payload as { preset: string }).preset, result: { kind: 'success' } } }
      }
      return original(req)
    })

    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const id = await provisionalId(deferral.api)

    const permPromise = deferral.api.call(request('session.permissions', { sessionId: id }))
    const setPromise = deferral.api.call(request('session.setPermission', { sessionId: id, preset: 'workspace-write' }))
    await deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: 'first prompt' }],
    }))
    releaseCatalog()

    await expect(setPromise).resolves.toMatchObject({ ok: true, value: { preset: 'workspace-write' } })
    await expect(permPromise).resolves.toMatchObject({ ok: true, value: { current: 'workspace-write', provisional: false } })
    expect(sessionPrompt).toHaveBeenCalledOnce()
    expect(setPermCalls).toEqual([{ sessionId: id, preset: 'workspace-write' }])
    expect(deferral.isProvisional(id)).toBe(false)
  })

  it('clears stale permissionPreset when Host accepts session.setPermission after partial materialization', async () => {
    const { api, call, sessionCreate, sessionPrompt } = apiHarness()
    const original = call.getMockImplementation()!
    const setPermCalls: Array<unknown> = []
    let failModelOnce = true
    const catalog = {
      defaultPreset: 'danger-full-access',
      defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'workspace-write', name: 'Workspace' },
        { value: 'danger-full-access', name: 'Full access' },
      ],
    }
    call.mockImplementation(async (req) => {
      if (req.method === 'permission.catalog') return { ok: true, value: catalog }
      if (req.method === 'session.selectModel' && failModelOnce) {
        failModelOnce = false
        return { ok: false, error: { code: 'internal', message: 'transient model error', details: {} } }
      }
      if (req.method === 'session.selectModel') {
        return { ok: true, value: { selected: { provider: 'p', model: 'm1' } } }
      }
      if (req.method === 'session.setPermission') {
        setPermCalls.push(req.payload)
        return { ok: true, value: { preset: (req.payload as { preset: string }).preset, result: { kind: 'success' } } }
      }
      return original(req)
    })

    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const id = await provisionalId(deferral.api)

    await deferral.api.call(request('session.selectModel', { sessionId: id, provider: 'p', model: 'm1' }))
    await deferral.api.call(request('session.setPermission', { sessionId: id, preset: 'read-only' }))

    await expect(deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: 'first' }],
    }))).resolves.toEqual({ ok: false, error: { code: 'internal', message: 'transient model error', details: {} } })
    expect(sessionCreate).toHaveBeenCalledOnce()

    await expect(deferral.api.call(request('session.setPermission', { sessionId: id, preset: 'workspace-write' })))
      .resolves.toMatchObject({ ok: true, value: { preset: 'workspace-write' } })

    await expect(deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: 'retry' }],
    }))).resolves.toEqual({ ok: true, value: { accepted: true } })
    expect(sessionPrompt).toHaveBeenCalledOnce()
    expect(setPermCalls).toEqual([{ sessionId: id, preset: 'workspace-write' }])
  })

  it('fails materialization when Host session.setPermission returns a logical error result', async () => {
    const { api, call, sessionPrompt } = apiHarness()
    const original = call.getMockImplementation()!
    let returnLogicalError = true
    const catalog = {
      defaultPreset: 'danger-full-access',
      defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
      options: [
        { value: 'workspace-write', name: 'Workspace' },
        { value: 'danger-full-access', name: 'Full access' },
      ],
    }
    call.mockImplementation(async (req) => {
      if (req.method === 'permission.catalog') return { ok: true, value: catalog }
      if (req.method === 'session.setPermission') {
        if (returnLogicalError) {
          returnLogicalError = false
          return {
            ok: true,
            value: {
              preset: 'workspace-write',
              commandId: 'c1',
              result: { kind: 'error', text: 'auto unavailable' },
            },
          }
        }
        return { ok: true, value: { preset: 'workspace-write', commandId: 'c2', result: { kind: 'success' } } }
      }
      return original(req)
    })

    const deferral = createSessionDeferral(api, true)
    if (deferral === undefined) throw new Error('deferral should be enabled')
    const id = await provisionalId(deferral.api)

    await deferral.api.call(request('session.setPermission', { sessionId: id, preset: 'workspace-write' }))
    await expect(deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: 'hello' }],
    }))).resolves.toEqual({
      ok: false,
      error: { code: 'bad-request', message: 'auto unavailable', details: {} },
    })
    expect(sessionPrompt).not.toHaveBeenCalled()
    expect(deferral.isProvisional(id)).toBe(true)

    await expect(deferral.api.call(request('session.prompt', {
      sessionId: id,
      mode: 'queue',
      content: [{ type: 'text', text: 'hello' }],
    }))).resolves.toEqual({ ok: true, value: { accepted: true } })
    expect(sessionPrompt).toHaveBeenCalledOnce()
    expect(deferral.isProvisional(id)).toBe(false)
  })
})
