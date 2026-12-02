// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { approvalPromptForCall } from '../src/background/authorization.ts'
import { dispatchToolCall, type InputRuntime } from '../src/background/tools.ts'
import type { TabFrame } from '../src/background/frames.ts'
import { actionCoveredByTrustedOrigins } from '../src/security/trusted-origins.ts'

describe('browser_upload mandatory approval and basename-only display guard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const frames: TabFrame[] = [
    { frameId: 0, parentFrameId: -1, documentId: 'doc-0', url: 'https://app.example.com/upload' },
  ]

  it('sets canTrust=false and redacts full host directory paths to basenames only', () => {
    const prompt = approvalPromptForCall(
      {
        id: 'up-1',
        name: 'browser_upload',
        args: {
          selector: '#file-input',
          paths: ['/var/tmp/private-dir/contract.pdf', '/tmp/nested/avatar.png'],
        },
      },
      'auto',
      frames,
      'en',
    )

    expect(prompt).toBeDefined()
    expect(prompt?.kind).toBe('action')
    expect(prompt?.canTrust).toBe(false)
    expect(prompt?.origins).toEqual(['https://app.example.com'])
    expect(prompt?.summary).toContain('contract.pdf')
    expect(prompt?.summary).toContain('avatar.png')
    expect(prompt?.summary).not.toContain('private-dir')
    expect(prompt?.summary).not.toContain('/var/tmp')
  })

  it('cannot be bypassed by trustedActionOrigins', () => {
    const prompt = approvalPromptForCall(
      {
        id: 'up-2',
        name: 'browser_upload',
        args: { selector: '#file-input', paths: ['/tmp/doc.pdf'] },
      },
      'auto',
      frames,
      'zh',
    )!

    expect(actionCoveredByTrustedOrigins(prompt, ['https://app.example.com'])).toBe(false)
    expect(actionCoveredByTrustedOrigins(prompt, ['https://*.example.com'])).toBe(false)
  })

  it('still calls authorize for browser_upload even when unrestrictedAccess is true', async () => {
    vi.stubGlobal('chrome', {
      webNavigation: {
        getAllFrames: vi.fn(async () => frames),
      },
      tabs: {
        sendMessage: vi.fn(async () => ({ ok: true, result: { text: 'ok' } })),
      },
    })

    const authorize = vi.fn(async () => 'denied' as const)
    const runSpy = vi.fn()
    const run: InputRuntime['run'] = async () => {
      runSpy()
      return undefined as never
    }

    const answer = await dispatchToolCall(
      {
        id: 'up-3',
        name: 'browser_upload',
        args: { selector: '#file-input', paths: ['/tmp/report.pdf'] },
      },
      'auto',
      { maxItems: 60, maxChars: 12_000 },
      authorize,
      undefined,
      { id: 12, windowId: 1, url: 'https://app.example.com/upload', title: 'Upload' },
      () => true,
      { unrestrictedAccess: true, input: { supported: true, run } },
    )

    expect(authorize).toHaveBeenCalledTimes(1)
    expect(runSpy).not.toHaveBeenCalled()
    expect(answer.ok).toBe(false)
  })
})
