// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  dispatchKey,
  InputError,
  pasteShortcutModifier,
  setInputFiles,
  typeAsKeystrokes,
} from '../src/background/input-actions.ts'
import { resolveDebuggerFrame } from '../src/background/debugger-frame.ts'
import { InputStateStore } from '../src/background/input-state.ts'
import { strokeForKey } from '../src/background/keys.ts'
import type { CdpClient } from '../src/background/debugger-session.ts'

describe('PR 2 CDP input actions, keys, state, and frame resolution', () => {
  function mockClient() {
    const sent: Array<{ method: string; params?: Record<string, unknown> }> = []
    const client: CdpClient = {
      send: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        sent.push({ method, params })
        if (method === 'DOM.getDocument') return { root: { nodeId: 1 } }
        if (method === 'DOM.querySelector') return { nodeId: 42 }
        if (method === 'DOM.requestNode') return { nodeId: 99 }
        return {}
      }),
    }
    return { client, sent }
  }

  it('resolves aliases, chords, repeat bounds, held modifier state, and platform paste modifier', async () => {
    expect(strokeForKey('esc')?.key).toBe('Escape')
    expect(strokeForKey('return')?.key).toBe('Enter')
    expect(pasteShortcutModifier('Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('Meta')
    expect(pasteShortcutModifier('Mozilla/5.0 (X11; Linux x86_64)')).toBe('Control')

    const { client, sent } = mockClient()
    const store = new InputStateStore()
    const state = store.get(5)

    await dispatchKey(client, state, { key: 'Shift', action: 'down' })
    expect(state.isModifierHeld('Shift')).toBe(true)
    await dispatchKey(client, state, { key: 'a' }, 'Mozilla/5.0 (Macintosh)')
    expect(sent[1]?.params?.modifiers).toBe(8)

    await expect(dispatchKey(client, state, { key: 'a', repeat: 101 })).rejects.toThrow(InputError)

    store.reset(5)
    expect(store.get(5).isModifierHeld('Shift')).toBe(false)
  })

  it('types keystrokes with Shift for uppercase letters and sets files in top-frame or iframe contexts', async () => {
    const { client, sent } = mockClient()
    const store = new InputStateStore()
    await typeAsKeystrokes(client, store.get(1), 'Ab')
    expect(sent.some((c) => c.method === 'Input.dispatchKeyEvent' && c.params?.modifiers === 8 && c.params?.text === 'A')).toBe(true)

    await setInputFiles(client, 'input[type=file]', ['/tmp/file.png'])
    expect(sent.some((c) => c.method === 'DOM.setFileInputFiles' && c.params?.nodeId === 42)).toBe(true)

    await expect(setInputFiles(client, 'input[type=file]', [])).rejects.toThrow(InputError)
  })

  it('resolves iframe execution context via ephemeral attribute and resolves frame-local nodeId', async () => {
    const attrCalls: string[] = []
    const rootDoc: Record<string, string> = {}
    vi.stubGlobal('chrome', {
      scripting: {
        executeScript: vi.fn(async ({ func, args }: { func: (n: string) => void; args: [string] }) => {
          attrCalls.push(args[0])
          if (attrCalls.length === 1) rootDoc[args[0]] = ''
          else delete rootDoc[args[0]]
          void func
          return [{ frameId: 7, result: undefined }]
        }),
      },
      webNavigation: {
        getFrame: vi.fn(async () => ({ documentId: 'doc-7' })),
      },
    })

    const frameClient: CdpClient = {
      send: vi.fn(async (method: string, params?: Record<string, unknown>) => {
        if (method === 'Runtime.evaluate' && typeof params?.expression === 'string' && params.expression.includes('hasAttribute')) {
          return { result: { value: Object.keys(rootDoc).length > 0 } }
        }
        if (method === 'Runtime.evaluate') return { result: { objectId: 'obj-1' } }
        if (method === 'DOM.requestNode') return { nodeId: 77 }
        return {}
      }),
    }
    const client: CdpClient = {
      send: frameClient.send,
      executionContexts: async () => [{ uniqueId: 'ctx-7', frameId: '7', client: frameClient }],
    }

    const resolved = await resolveDebuggerFrame(client, 1, { frameId: 7, parentFrameId: 0, documentId: 'doc-7', url: 'https://frame.example' })
    expect(resolved.uniqueId).toBe('ctx-7')
    expect(Object.keys(rootDoc)).toHaveLength(0)

    await setInputFiles(frameClient, 'input[type=file]', ['/tmp/frame-doc.txt'], resolved.uniqueId)
    expect(frameClient.send).toHaveBeenCalledWith('DOM.setFileInputFiles', { files: ['/tmp/frame-doc.txt'], nodeId: 77 })
    vi.unstubAllGlobals()
  })
})
