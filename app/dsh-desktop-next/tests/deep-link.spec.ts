import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildDesktopDeepLink,
  configureNextReleaseChannel,
  extractDeepLinkFromArgv,
  nextReleaseChannel,
  parseDesktopDeepLink,
} from '../src/deep-link.ts'
import { DesktopHostProcess } from '../src/host-process.ts'
import { apply as applyExtensions } from '../src/extensions.ts'

afterEach(() => {
  configureNextReleaseChannel(undefined)
  vi.restoreAllMocks()
})

describe('desktop deep-link parsing and isolation', () => {
  it('accepts only validated pair/open actions matching the expected channel scheme', () => {
    expect(parseDesktopDeepLink('omnimux://open', 'omnimux')).toEqual({
      scheme: 'omnimux',
      action: 'open',
    })
    expect(parseDesktopDeepLink('omnimux-dev://pair?request=5a9cbc41-bf3c-458f-ab03-dbd7b3d77be4', 'omnimux-dev')).toEqual({
      scheme: 'omnimux-dev',
      action: 'pair',
      requestId: '5a9cbc41-bf3c-458f-ab03-dbd7b3d77be4',
    })
    expect(parseDesktopDeepLink('OMNIMUX://PAIR/?request=abc_123', 'omnimux')).toEqual({
      scheme: 'omnimux',
      action: 'pair',
      requestId: 'abc_123',
    })
    expect(parseDesktopDeepLink('omnimux://pair', 'omnimux')).toEqual({
      scheme: 'omnimux',
      action: 'pair',
    })
  })

  it.each([
    ['cross-channel dev into stable', 'omnimux-dev://open', 'omnimux'],
    ['cross-channel prod into dev', 'omnimux://open', 'omnimux-dev'],
    ['http scheme', 'http://127.0.0.1:45120/ext/pair', 'omnimux'],
    ['javascript scheme', 'javascript:alert(1)', 'omnimux'],
    ['unknown action', 'omnimux://approve?request=abc', 'omnimux'],
    ['non-root path', 'omnimux://pair/extra?request=abc', 'omnimux'],
    ['credentials', 'omnimux://user:pass@open', 'omnimux'],
    ['control chars', 'omnimux://open\r\n', 'omnimux'],
    ['invalid request id chars', 'omnimux://pair?request=../../etc/passwd', 'omnimux'],
    ['overlong request id', `omnimux://pair?request=${'a'.repeat(129)}`, 'omnimux'],
    ['empty url', '', 'omnimux'],
  ])('rejects %s', (_label, rawUrl, expectedScheme) => {
    expect(parseDesktopDeepLink(rawUrl, expectedScheme)).toBeNull()
  })

  it('extracts the first valid deep link from argv while skipping argv[0] and flags', () => {
    expect(extractDeepLinkFromArgv(
      ['/Applications/OmniMux.app/Contents/MacOS/OmniMux', '--allow-file-access', 'omnimux://wrong', 'omnimux://pair?request=req_1'],
      'omnimux',
    )).toEqual({
      scheme: 'omnimux',
      action: 'pair',
      requestId: 'req_1',
    })
    expect(extractDeepLinkFromArgv(
      ['/Applications/OmniMux.app/Contents/MacOS/OmniMux', 'omnimux-dev://open'],
      'omnimux',
    )).toBeNull()
  })

  it('builds canonical links and rejects unsafe request ids', () => {
    expect(buildDesktopDeepLink('omnimux', 'open')).toBe('omnimux://open')
    expect(buildDesktopDeepLink('omnimux-dev', 'pair', 'req-123')).toBe('omnimux-dev://pair?request=req-123')
    expect(() => buildDesktopDeepLink('omnimux', 'pair', 'bad id/with spaces')).toThrow()
  })
})

describe('desktop-action reveal IPC and extensions exposure', () => {
  it('forwards { type: desktop-action, action: reveal } from Host IPC to onReveal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'next-reveal-ipc-'))
    const hostEntry = join(dir, 'host.mjs')
    writeFileSync(hostEntry, `
      process.send({ type: 'ready', url: 'http://127.0.0.1:45199/', injections: [] });
      process.send({ type: 'desktop-action', action: 'reveal' });
      process.send({ type: 'desktop-action', action: 'bogus' });
      setTimeout(() => process.exit(0), 200);
    `)
    const onReveal = vi.fn()
    const onRestart = vi.fn()
    const onTerminal = vi.fn()
    const host = new DesktopHostProcess(
      process.execPath,
      dir,
      dir,
      undefined,
      process.env,
      undefined,
      undefined,
      undefined,
      hostEntry,
      onRestart,
      undefined,
      undefined,
      onTerminal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      onReveal,
    )
    try {
      await host.start()
      await vi.waitFor(() => expect(onReveal).toHaveBeenCalledTimes(1))
      expect(onRestart).not.toHaveBeenCalled()
      expect(onTerminal).not.toHaveBeenCalled()
    } finally {
      await host.stop().catch(() => {})
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    ['stable', 'omnimux'],
    ['development', 'omnimux-dev'],
  ] as const)('exposes desktopActions.protocolScheme=%s and revealWindow()', (channel, expectedScheme) => {
    configureNextReleaseChannel(channel)
    expect(nextReleaseChannel()).toBe(channel)

    const provided = new Map<string, unknown>()
    const origSend = process.send
    const origConnected = Object.getOwnPropertyDescriptor(process, 'connected')
    const sendMock = vi.fn((_msg: unknown, cb?: (err: Error | null) => void) => { cb?.(null); return true })
    Object.defineProperty(process, 'connected', { value: true, configurable: true })
    Object.assign(process, { send: sendMock })
    try {
      const ctx = {
        profileContext: {
          name: 'desktop',
          dir: tmpdir(),
          packageManager: { command: process.execPath, args: ['-v'] },
        },
        on: () => {},
        once: () => {},
        inject: () => {},
        get: () => undefined,
        effect: () => {},
        logger: { exporter: () => {}, buffer: [] },
        provide: (key: string, value: unknown) => { provided.set(key, value) },
      }
      applyExtensions(ctx as never)
      const actions = provided.get('desktopActions') as {
        protocolScheme: string
        revealWindow: () => void
      }
      expect(actions.protocolScheme).toBe(expectedScheme)
      actions.revealWindow()
      expect(sendMock).toHaveBeenCalledWith(
        { type: 'desktop-action', action: 'reveal' },
        expect.any(Function),
      )
    } finally {
      if (origConnected) Object.defineProperty(process, 'connected', origConnected)
      else delete (process as { connected?: boolean }).connected
      if (origSend === undefined) delete (process as { send?: unknown }).send
      else Object.assign(process, { send: origSend })
      const ev = new EventEmitter()
      ev.removeAllListeners()
    }
  })
})
