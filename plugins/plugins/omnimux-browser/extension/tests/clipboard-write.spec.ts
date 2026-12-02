// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_WRITE_MESSAGE, sanitizeClipboardHtml } from '../src/shared/clipboard.ts'
import { dispatchPaste } from '../src/content/paste.ts'

describe('clipboard HTML sanitization, paste event dispatch, and offscreen sender guard', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('sanitizes rich clipboard HTML by stripping script/event-handlers and forbidden form tags', () => {
    const clean = sanitizeClipboardHtml('<p>Hello <b>world</b></p><script>alert(1)</script><img src=x onerror="evil()"><form><input value="x"></form>')
    expect(clean).toContain('<p>Hello <b>world</b></p>')
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('<form')
    expect(clean).not.toContain('<input')
  })

  it('dispatches cancelable bubble paste events with plain text and sanitized HTML', () => {
    if (typeof DataTransfer === 'undefined') {
      class MockDataTransfer {
        private readonly data = new Map<string, string>()
        get types(): string[] {
          return [...this.data.keys()]
        }
        setData(type: string, value: string): void {
          this.data.set(type, value)
        }
        getData(type: string): string {
          return this.data.get(type) ?? ''
        }
      }
      vi.stubGlobal('DataTransfer', MockDataTransfer)
    }
    if (typeof ClipboardEvent === 'undefined') {
      class MockClipboardEvent extends Event {
        readonly clipboardData: DataTransfer | null
        constructor(type: string, init?: ClipboardEventInit) {
          super(type, init)
          this.clipboardData = init?.clipboardData ?? null
        }
      }
      vi.stubGlobal('ClipboardEvent', MockClipboardEvent)
    }

    const target = document.createElement('div')
    let seenPlain = ''
    let seenHtml = ''
    let wasCancelable = false
    target.addEventListener('paste', (event: Event) => {
      const clip = event as ClipboardEvent
      seenPlain = clip.clipboardData?.getData('text/plain') ?? ''
      seenHtml = clip.clipboardData?.getData('text/html') ?? ''
      wasCancelable = event.cancelable
      event.preventDefault()
    })
    const handled = dispatchPaste(target, { text: 'hello', html: '<b>hello</b><script>bad()</script>' })
    expect(handled).toBe(true)
    expect(wasCancelable).toBe(true)
    expect(seenPlain).toBe('hello')
    expect(seenHtml).toContain('<b>hello</b>')
    expect(seenHtml).not.toContain('<script')
  })

  it('rejects offscreen clipboard messages from foreign extension sender IDs', async () => {
    let registeredListener: ((msg: unknown, sender: { id?: string }, sendResponse: (res: unknown) => void) => void) | undefined
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'expected-extension-id',
        onMessage: {
          addListener: vi.fn((fn) => { registeredListener = fn }),
        },
      },
    })
    const written: Record<string, string> = {}
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn((cmd: string) => {
        if (cmd !== 'copy') return false
        const copyEvent = new Event('copy', { cancelable: true }) as ClipboardEvent
        Object.defineProperty(copyEvent, 'clipboardData', {
          value: {
            setData: (type: string, data: string) => { written[type] = data },
          },
        })
        document.dispatchEvent(copyEvent)
        return true
      }),
      configurable: true,
    })

    await import('../src/offscreen/clipboard.ts')
    expect(registeredListener).toBeTypeOf('function')

    const foreignRespond = vi.fn()
    registeredListener!(
      { type: CLIPBOARD_WRITE_MESSAGE, target: 'offscreen', payload: { text: 'hi' } },
      { id: 'foreign-extension-id' },
      foreignRespond,
    )
    expect(foreignRespond).not.toHaveBeenCalled()

    const validRespond = vi.fn()
    registeredListener!(
      { type: CLIPBOARD_WRITE_MESSAGE, target: 'offscreen', payload: { text: 'hi', html: '<b>hi</b><script>x()</script>' } },
      { id: 'expected-extension-id' },
      validRespond,
    )
    expect(validRespond).toHaveBeenCalledWith({
      ok: true,
      outcome: { rich: true, plainDerived: false, plainText: 'hi' },
    })
    expect(written['text/plain']).toBe('hi')
    expect(written['text/html']).toBe('<b>hi</b>')
  })
})
