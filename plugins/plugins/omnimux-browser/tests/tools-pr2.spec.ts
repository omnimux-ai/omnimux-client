import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { BridgeServer } from '../src/server.ts'
import { registerBrowserTools } from '../src/tools.ts'

describe('PR 2 browser tool extensions (query, rich input, clipboard, upload)', () => {
  const dirs: string[] = []

  afterEach(() => {
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  function setup() {
    const tools = new Map<string, Record<string, unknown>>()
    const ctx = {
      tools: {
        register: vi.fn((def: Record<string, unknown> & { name: string }) => {
          tools.set(def.name, def)
          return () => { tools.delete(def.name) }
        }),
      },
    } as unknown as Context
    const requestTool = vi.fn(async () => ({ text: 'ok' }))
    const bridge = { requestTool } as unknown as BridgeServer
    registerBrowserTools(ctx, bridge, { toolTimeoutMs: 5_000, snapshotMaxChars: 12_000, maxInteractiveItems: 60 })
    return { tools, requestTool }
  }

  it('validates browser_upload paths on host before invoking the bridge and passes canonical realpaths', async () => {
    const { tools, requestTool } = setup()
    const upload = tools.get('browser_upload')!
    const exec = { signal: new AbortController().signal, agent: { id: 'sess-up' } }

    const dir = mkdtempSync(join(tmpdir(), 'omnimux-tool-up-'))
    dirs.push(dir)
    const doc = join(dir, 'asset.png')
    writeFileSync(doc, 'pngbytes')
    const blocked = join(dir, '.env')
    writeFileSync(blocked, 'KEY=secret')
    const evilLink = join(dir, 'cover.png')
    symlinkSync(blocked, evilLink)

    // Bidirectional check: symlink to .env fails BEFORE requestTool is ever called.
    await expect((upload.execute as (a: unknown, e: typeof exec) => Promise<unknown>)({ selector: 'input[type=file]', paths: [evilLink] }, exec))
      .rejects.toThrow(/upload security policy/i)
    expect(requestTool).not.toHaveBeenCalled()

    await (upload.execute as (a: unknown, e: typeof exec) => Promise<unknown>)({ index: 4, frame: 2, paths: [doc] }, exec)
    expect(requestTool).toHaveBeenCalledWith(
      'browser_upload',
      { index: 4, frame: 2, paths: [realpathSync(doc)] },
      exec.signal,
      5_000,
      'sess-up',
    )
  })

  it('forwards snapshot(query, frame), clipboard, and rich click/type/press arguments', async () => {
    const { tools, requestTool } = setup()
    const exec = { signal: new AbortController().signal }

    await (tools.get('browser_snapshot')!.execute as (a: unknown, e: typeof exec) => Promise<unknown>)(
      { frame: 3, query: { text: 'Publish', includeHidden: true, limit: 5 } },
      exec,
    )
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_snapshot',
      { frame: 3, query: { text: 'Publish', includeHidden: true, limit: 5 } },
      exec.signal,
      5_000,
    )

    await (tools.get('browser_clipboard')!.execute as (a: unknown, e: typeof exec) => Promise<unknown>)(
      { action: 'paste', method: 'event', text: 'hi', html: '<b>hi</b>', selector: '#editor' },
      exec,
    )
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_clipboard',
      { action: 'paste', method: 'event', text: 'hi', html: '<b>hi</b>', selector: '#editor' },
      exec.signal,
      5_000,
    )

    await (tools.get('browser_type')!.execute as (a: unknown, e: typeof exec) => Promise<unknown>)(
      { selector: '[contenteditable]', text: 'draft', mode: 'insert', trusted: true },
      exec,
    )
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_type',
      { selector: '[contenteditable]', text: 'draft', mode: 'insert', trusted: true },
      exec.signal,
      5_000,
    )

    await (tools.get('browser_press')!.execute as (a: unknown, e: typeof exec) => Promise<unknown>)(
      { key: 'a', modifiers: ['Meta'], action: 'press', repeat: 1, trusted: true },
      exec,
    )
    expect(requestTool).toHaveBeenLastCalledWith(
      'browser_press',
      { key: 'a', modifiers: ['Meta'], action: 'press', repeat: 1, trusted: true },
      exec.signal,
      5_000,
    )
  })
})
