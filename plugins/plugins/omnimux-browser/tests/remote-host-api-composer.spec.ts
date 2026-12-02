import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { describe, expect, it, vi } from 'vitest'
import {
  createRemoteHostApi,
  isCommandLine,
  permissionSwitchLine,
  type HostConnectionLike,
  type TypertGatewayLike,
} from '../src/remote-host-api.ts'
import type { HostRpcCall } from '../src/host-api.ts'

function rpcCall(method: string, payload: unknown, rpcId = 'rpc-1'): HostRpcCall {
  return { rpcId, method, payload, signal: new AbortController().signal }
}

function makeApi(invoke: TypertGatewayLike['invoke']) {
  const peer = new Peer(new Context(), { principal: { kind: 'owner' } })
  const gateway: TypertGatewayLike = {
    invoke,
    wireStream: {
      open: vi.fn(async () => ({ async *[Symbol.asyncIterator]() {} })) as unknown as TypertGatewayLike['wireStream']['open'],
      failure: (error: unknown) => {
        const value = error as { code?: unknown; message?: unknown; details?: unknown }
        return {
          code: typeof value.code === 'string' ? value.code : 'internal',
          message: typeof value.message === 'string' ? value.message : String(error),
          details: typeof value.details === 'object' && value.details !== null ? value.details : {},
        }
      },
    },
  }
  const connection: HostConnectionLike = {
    browserPeer: peer,
    createSharedFetchHandler: () => ({
      fetch: vi.fn(async () => Response.json({ ok: true })),
    }),
  }
  return createRemoteHostApi(gateway, connection)
}

describe('RemoteHostApi PR 2 composer RPCs', () => {
  it('validates command line syntax and formats /permission switch commands', () => {
    expect(permissionSwitchLine('workspace-write')).toBe('/permission workspace-write')
    expect(isCommandLine('/help')).toBe(true)
    expect(isCommandLine('/review-pr arg1')).toBe(true)
    expect(isCommandLine(' /help')).toBe(false)
    expect(isCommandLine('/Invalid')).toBe(false)
    expect(isCommandLine('/usr/local/bin')).toBe(false)
  })

  it('serves permission.catalog and session.permissions with/without projections', async () => {
    const invoke = vi.fn(async ({ namespace, method }: { namespace: string; method: string }) => {
      if (namespace === 'permissionPresets' && method === 'catalog') {
        return {
          options: [
            { value: 'read-only', name: 'Read only' },
            { value: 'workspace-write', name: 'Workspace', description: 'Safe edits' },
          ],
          defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
          defaultPreset: 'workspace-write',
        }
      }
      if (namespace === 'session' && method === 'projections') {
        return { values: { permissions: { currentValue: 'read-only' } } }
      }
      return {}
    })
    const api = makeApi(invoke)

    const cat = await api.call(rpcCall('permission.catalog', undefined))
    expect(cat).toEqual({
      ok: true,
      value: {
        options: [
          { value: 'read-only', name: 'Read only' },
          { value: 'workspace-write', name: 'Workspace', description: 'Safe edits' },
        ],
        defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
        defaultPreset: 'workspace-write',
      },
    })

    const perms = await api.call(rpcCall('session.permissions', { sessionId: 's1' }))
    expect(perms).toMatchObject({
      ok: true,
      value: { current: 'read-only', routable: true, provisional: false, defaultPreset: 'workspace-write' },
    })

    invoke.mockImplementationOnce(async () => ({
      options: [{ value: 'workspace-write', name: 'Workspace' }],
      defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
      defaultPreset: 'workspace-write',
    })).mockImplementationOnce(async () => ({ values: {} }))

    const noProj = await api.call(rpcCall('session.permissions', { sessionId: 's2' }))
    expect(noProj).toMatchObject({
      ok: true,
      value: { current: 'workspace-write', routable: false },
    })
  })

  it('validates session.setPermission against catalog and executes /permission command', async () => {
    const invoke = vi.fn(async ({ namespace, method }: { namespace: string; method: string }) => {
      if (namespace === 'permissionPresets' && method === 'catalog') {
        return {
          options: [{ value: 'workspace-write', name: 'Workspace' }],
          defaultOptions: [{ value: 'workspace-write', name: 'Workspace' }],
          defaultPreset: 'workspace-write',
        }
      }
      if (namespace === 'commands' && method === 'execute') {
        return { commandId: 'cmd-1', result: { kind: 'success', text: 'Switched', sourceEventSeq: 4 } }
      }
      return {}
    })
    const api = makeApi(invoke)

    const bad = await api.call(rpcCall('session.setPermission', { sessionId: 's1', preset: 'unknown-preset' }))
    expect(bad).toMatchObject({ ok: false, error: { code: 'bad-request' } })

    const good = await api.call(rpcCall('session.setPermission', { sessionId: 's1', preset: 'workspace-write' }))
    expect(good).toEqual({
      ok: true,
      value: {
        preset: 'workspace-write',
        commandId: 'cmd-1',
        result: { kind: 'success', text: 'Switched', sourceEventSeq: 4 },
      },
    })
    expect(invoke).toHaveBeenCalledWith(expect.objectContaining({
      namespace: 'commands',
      method: 'execute',
      args: { agentId: 's1', line: '/permission workspace-write', submittedAttachments: [] },
    }))
  })

  it('handles commands.list (passive active/inactive), commands.execute, and skills.list', async () => {
    const invoke = vi.fn(async ({ namespace, method }: { namespace: string; method: string }) => {
      if (namespace === 'session' && method === 'state') return { active: false }
      if (namespace === 'commands' && method === 'list') {
        return [{ name: 'clear', description: 'Reset chat', input: { hint: '[all]' }, definitionId: 'core:clear' }]
      }
      if (namespace === 'commands' && method === 'execute') return undefined
      if (namespace === 'skills' && method === 'list') {
        return { skills: [{ name: 'ui-review', description: 'Review UI', modelInvocable: true, whenToUse: 'UI QA' }] }
      }
      return {}
    })
    const api = makeApi(invoke)

    const provisional = await api.call(rpcCall('commands.list', { sessionId: 's1', passive: true }))
    expect(provisional).toEqual({ ok: true, value: { commands: [], provisional: true } })

    invoke.mockImplementationOnce(async () => ({ active: true }))
    const active = await api.call(rpcCall('commands.list', { sessionId: 's1', passive: true }))
    expect(active).toEqual({
      ok: true,
      value: {
        commands: [{ name: 'clear', description: 'Reset chat', hint: '[all]', definitionId: 'core:clear' }],
        provisional: false,
      },
    })

    const badSyntax = await api.call(rpcCall('commands.execute', { sessionId: 's1', line: '/usr/bin/env' }))
    expect(badSyntax).toMatchObject({ ok: false, error: { code: 'bad-request' } })

    const unknownCmd = await api.call(rpcCall('commands.execute', { sessionId: 's1', line: '/doesnotexist' }))
    expect(unknownCmd).toMatchObject({ ok: false, error: { code: 'bad-request' } })

    const skills = await api.call(rpcCall('skills.list', { sessionId: 's1' }))
    expect(skills).toEqual({
      ok: true,
      value: {
        skills: [{ name: 'ui-review', description: 'Review UI', whenToUse: 'UI QA', modelInvocable: true }],
        provisional: false,
      },
    })
  })
})
