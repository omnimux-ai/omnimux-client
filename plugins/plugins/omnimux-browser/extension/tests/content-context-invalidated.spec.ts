// @vitest-environment jsdom
/**
 * Regression suite for orphaned content scripts after extension reload/update.
 *
 * When Chrome reloads an unpacked or updated MV3 extension while existing tabs
 * stay open, calls into `chrome.runtime.*`, `chrome.storage.*`, and
 * `chrome.i18n.*` throw `Error: Extension context invalidated.` synchronously
 * (before returning a Promise) or set `chrome.runtime.id = undefined` / return
 * `chrome-extension://invalid/...`. Every test here exercises those real
 * failure shapes and fails without the fix.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import {
  CONTENT_SCRIPT_LISTENER,
  CONTENT_SELECTION_WATCHER,
  createContentSelectionWatcher,
  registerContentScript,
} from '../src/content/runtime-lifecycle.ts'
import { initFabCompanion } from '../src/content/fab-companion.ts'
import { FEATURE_FLAG, subscribeFlag, watchFlag } from '../src/feature-flags.ts'
import { watchUiLocalePreference } from '../src/i18n.ts'
import { sendTiktokShortcut } from '../src/content/tiktok-scene/transport.ts'
import { detectCopilotLocale } from '../src/content/twitter-copilot/menu.ts'
import {
  clearPendingPoster,
  readPendingPoster,
  readPosterTheme,
  savePendingPoster,
  savePosterTheme,
} from '../src/content/twitter-poster/compose.ts'
import { browserTransport } from '../src/content/media-hover/actions.ts'
import { hoverCopy } from '../src/content/media-hover/copy.ts'
import { generateOpinionResult } from '../src/content/twitter-poster/opinion.ts'
import { safeInvokeSendResponse } from '../src/shared/extension-context.ts'
import type { HoveredMedia } from '../src/content/media-hover/types.ts'

const originalGetSelection = window.getSelection

function invalidContextError(): Error {
  return new Error('Extension context invalidated.')
}

function sampleHoveredMedia(): HoveredMedia {
  return {
    id: 'media-1',
    type: 'image',
    src: 'https://example.com/photo.jpg',
    previewSrc: 'https://example.com/photo.jpg',
    width: 400,
    height: 300,
    naturalWidth: 800,
    naturalHeight: 600,
    alt: 'sample',
    capturedAt: 1_700_000_000_000,
    pageUrl: 'https://example.com/post',
    pageTitle: 'Example Post',
  }
}

afterEach(() => {
  const fabShell = window as unknown as { __omnimux_fab_unsubscribe?: () => void }
  fabShell.__omnimux_fab_unsubscribe?.()
  delete fabShell.__omnimux_fab_unsubscribe

  const contentGlobal = globalThis as Record<string, unknown>
  const watcher = contentGlobal[CONTENT_SELECTION_WATCHER] as { dispose?: () => void } | undefined
  watcher?.dispose?.()
  delete contentGlobal[CONTENT_SCRIPT_LISTENER]
  delete contentGlobal[CONTENT_SELECTION_WATCHER]
  delete contentGlobal.__dshBrowserWorkstation
  delete contentGlobal.__dshBrowserMediaAttach

  document.getElementById('omnimux-companion-root')?.remove()
  document.documentElement.lang = ''
  document.title = ''
  document.body.innerHTML = ''
  window.getSelection = originalGetSelection
  localStorage.clear()

  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('extension context invalidated guards', () => {
  it('stops forwarding selections exactly at the invalidating Chrome callback (#558)', async () => {
    // For a listener that sees a finite sequence of selections and a Chrome context invalidation, each earlier selection is forwarded and every later selection is ignored.
    const eventCounts = fc.record({
      liveSelections: fc.integer({ min: 0, max: 4 }),
      laterSelections: fc.integer({ min: 1, max: 4 }),
    })
    vi.useFakeTimers()
    await fc.assert(fc.asyncProperty(eventCounts, async ({ liveSelections, laterSelections }) => {
      const sendMessage = vi.fn((message: { type?: string }) => {
        if (message.type === 'DSH_CONTENT_READY') {
          return Promise.resolve({ selectionWatch: true, selectionWatchRevision: 1, selectionWatchEpoch: 'e1' })
        }
        if (sendMessage.mock.calls.length > liveSelections + 1) throw invalidContextError()
        return Promise.resolve(undefined)
      })
      vi.stubGlobal('chrome', {
        runtime: {
          id: 'ext-1',
          sendMessage,
          onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      })
      let selectedText = ''
      window.getSelection = (() => ({ toString: () => selectedText })) as unknown as typeof window.getSelection
      const watcher = createContentSelectionWatcher()
      const dispose = vi.spyOn(watcher, 'dispose')
      const handle = registerContentScript({ onMessage: vi.fn(), selectionWatcher: watcher })
      try {
        await vi.advanceTimersByTimeAsync(0)
        expect(sendMessage).toHaveBeenCalledWith({ type: 'DSH_CONTENT_READY' })
        for (let i = 0; i <= liveSelections + laterSelections; i += 1) {
          selectedText = `Selection ${i}`
          document.dispatchEvent(new Event('selectionchange'))
          await vi.advanceTimersByTimeAsync(300)
        }
        expect(sendMessage.mock.calls.map(([message]) => message.type))
          .toEqual(['DSH_CONTENT_READY', ...Array(liveSelections + 1).fill('DSH_SELECTION')])
        expect(dispose).toHaveBeenCalledOnce()
      } finally {
        handle.dispose()
        vi.clearAllTimers()
      }
    }), {
      seed: 558,
      numRuns: 18,
      examples: [[{ liveSelections: 0, laterSelections: 1 }]],
    })
  })

  it('keeps the companion absent for every unusable Chrome entry URL (#558)', () => {
    // If Chrome no longer supplies a usable extension page URL, loading a new companion should leave the DOM without an iframe.
    for (const failure of ['synchronous-exception', 'invalid-url']) {
      for (const runtimeId of ['ext-1', undefined]) {
        vi.stubGlobal('chrome', {
          runtime: {
            id: runtimeId,
            getURL: (path: string) => {
              if (failure === 'synchronous-exception') throw invalidContextError()
              return `chrome-extension://invalid/${path}`
            },
            sendMessage: vi.fn(),
            onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
          },
        })
        expect(() => initFabCompanion()).not.toThrow()
        expect(document.getElementById('omnimux-companion-root')).toBeNull()
      }
    }
  })

  it('swallows synchronous Extension context invalidated. on DSH_SELECTION and disposes the watcher', async () => {
    vi.useFakeTimers()
    let throwInvalid = false
    const sendMessage = vi.fn((message: { type?: string }) => {
      if (message.type === 'DSH_CONTENT_READY') {
        return Promise.resolve({ selectionWatch: true, selectionWatchRevision: 1, selectionWatchEpoch: 'e1' })
      }
      if (throwInvalid) throw invalidContextError()
      return Promise.resolve(undefined)
    })
    const onMessage = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }
    vi.stubGlobal('chrome', {
      runtime: { id: 'ext-1', sendMessage, onMessage },
    })

    let selectedText = 'first orphaned selection'
    window.getSelection = (() => null) as unknown as typeof window.getSelection

    const watcher = createContentSelectionWatcher()
    registerContentScript({ onMessage: vi.fn(), selectionWatcher: watcher })
    await Promise.resolve()
    await Promise.resolve()
    expect(sendMessage).toHaveBeenCalledWith({ type: 'DSH_CONTENT_READY' })

    throwInvalid = true
    window.getSelection = (() => ({ toString: () => selectedText })) as unknown as typeof window.getSelection
    document.dispatchEvent(new Event('selectionchange'))
    await expect(vi.advanceTimersByTimeAsync(300)).resolves.not.toThrow()
    expect(sendMessage).toHaveBeenCalledTimes(2)

    // Subsequent selections must not fire again because invalidation disposed the watcher.
    selectedText = 'second orphaned selection'
    document.dispatchEvent(new Event('selectionchange'))
    await vi.advanceTimersByTimeAsync(400)
    expect(sendMessage).toHaveBeenCalledTimes(2)
  })

  it('handles invalidated runtime during registerContentScript without throwing', () => {
    const addListener = vi.fn(() => {
      throw invalidContextError()
    })
    const sendMessage = vi.fn(() => {
      throw invalidContextError()
    })
    vi.stubGlobal('chrome', {
      runtime: { id: undefined, onMessage: { addListener, removeListener: vi.fn() }, sendMessage },
    })

    const watcher = createContentSelectionWatcher()
    const disposeSpy = vi.spyOn(watcher, 'dispose')
    const handle = registerContentScript({ onMessage: vi.fn(), selectionWatcher: watcher })

    expect(disposeSpy).toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    handle.dispose()
  })

  it('skips mounting #omnimux-companion-root when runtime.getURL throws or returns the invalid URL sentinel', () => {
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'ext-1',
        getURL: vi.fn(() => {
          throw invalidContextError()
        }),
        sendMessage: vi.fn(),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    })

    expect(() => initFabCompanion()).not.toThrow()
    expect(document.getElementById('omnimux-companion-root')).toBeNull()

    vi.stubGlobal('chrome', {
      runtime: {
        id: 'ext-1',
        getURL: vi.fn(() => 'chrome-extension://invalid/panel/index.html?mode=float'),
        sendMessage: vi.fn(),
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    })

    expect(() => initFabCompanion()).not.toThrow()
    expect(document.getElementById('omnimux-companion-root')).toBeNull()
  })

  it('tears down fab companion polling and removes runtime listener when PAGE_CONTEXT_UPDATE hits invalidation', async () => {
    vi.useFakeTimers()
    let invalidated = false
    const sendMessage = vi.fn(() => {
      if (invalidated) throw invalidContextError()
      return Promise.resolve(undefined)
    })
    const addListener = vi.fn()
    const removeListener = vi.fn()

    vi.stubGlobal('chrome', {
      runtime: {
        id: 'ext-1',
        getURL: (path: string) => `chrome-extension://ext-1/${path}`,
        sendMessage,
        onMessage: { addListener, removeListener },
      },
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({}),
          set: vi.fn().mockResolvedValue(undefined),
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    })

    document.title = 'Initial Page'
    initFabCompanion()
    expect(document.getElementById('omnimux-companion-root')).not.toBeNull()
    expect(addListener).toHaveBeenCalledTimes(2)

    invalidated = true
    document.title = 'Navigated Page'
    await vi.advanceTimersByTimeAsync(900)

    const callsAfterInvalidation = sendMessage.mock.calls.length
    expect(callsAfterInvalidation).toBeGreaterThanOrEqual(1)
    expect(removeListener).toHaveBeenCalled()

    document.title = 'Navigated Again'
    await vi.advanceTimersByTimeAsync(3_200)
    expect(sendMessage).toHaveBeenCalledTimes(callsAfterInvalidation)
  })

  it('resolves openWithMedia to false without leaking timers when ISSUE_FLOAT_MEDIA_GRANT throws synchronously', async () => {
    const sendMessage = vi.fn(() => {
      throw invalidContextError()
    })
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'ext-1',
        getURL: (path: string) => `chrome-extension://ext-1/${path}`,
        sendMessage,
        onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      storage: {
        local: {
          get: vi.fn().mockResolvedValue({}),
          set: vi.fn().mockResolvedValue(undefined),
        },
        onChanged: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
    })

    initFabCompanion()
    const frame = document.getElementById('omnimux-companion-root')!.shadowRoot!.getElementById('omnimux-panel-iframe') as HTMLIFrameElement
    vi.spyOn(frame, 'contentWindow', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window)
    const workstation = (globalThis as { __dshBrowserWorkstation?: { openWithMedia: (media: HoveredMedia) => Promise<boolean> } }).__dshBrowserWorkstation
    expect(workstation).toBeDefined()

    const media = sampleHoveredMedia()
    const result = await workstation!.openWithMedia(media)
    expect(result).toBe(false)
    expect(sendMessage).toHaveBeenCalledWith({ type: 'ISSUE_FLOAT_MEDIA_GRANT', payload: media })
  })

  it('guards feature-flags and i18n listeners when addListener or removeListener throws invalidated error', () => {
    const throwingAdd = vi.fn(() => {
      throw invalidContextError()
    })
    vi.stubGlobal('chrome', {
      storage: { onChanged: { addListener: throwingAdd, removeListener: vi.fn() } },
      runtime: { id: 'ext-1', onMessage: { addListener: throwingAdd, removeListener: vi.fn() } },
    })

    const unwatchBroken = watchFlag(FEATURE_FLAG.fab, vi.fn())
    const unsubBroken = subscribeFlag(FEATURE_FLAG.fab, vi.fn())
    const unwatchLocaleBroken = watchUiLocalePreference(vi.fn())
    expect(() => unwatchBroken()).not.toThrow()
    expect(() => unsubBroken()).not.toThrow()
    expect(() => unwatchLocaleBroken()).not.toThrow()

    const throwingRemove = vi.fn(() => {
      throw invalidContextError()
    })
    vi.stubGlobal('chrome', {
      storage: { onChanged: { addListener: vi.fn(), removeListener: throwingRemove } },
      runtime: { id: 'ext-1', onMessage: { addListener: vi.fn(), removeListener: throwingRemove } },
    })

    const unsubActive = subscribeFlag(FEATURE_FLAG.fab, vi.fn())
    const unwatchLocaleActive = watchUiLocalePreference(vi.fn())
    expect(() => unsubActive()).not.toThrow()
    expect(() => unwatchLocaleActive()).not.toThrow()
    expect(throwingRemove).toHaveBeenCalledTimes(3)
  })

  it('keeps sibling copilot locale, tiktok transport, and twitter poster storage safe on invalidated context', async () => {
    const getUILanguage = vi.fn(() => {
      throw invalidContextError()
    })
    const sendMessage = vi.fn(() => {
      throw invalidContextError()
    })
    const storageLocal = {
      get: vi.fn(() => {
        throw invalidContextError()
      }),
      set: vi.fn(() => {
        throw invalidContextError()
      }),
      remove: vi.fn(() => {
        throw invalidContextError()
      }),
    }
    vi.stubGlobal('navigator', { language: 'zh-CN', languages: ['en-US'] })
    vi.stubGlobal('chrome', {
      i18n: { getUILanguage },
      runtime: { id: 'ext-1', sendMessage },
      storage: { local: storageLocal },
    })

    expect(detectCopilotLocale()).toBe('zh')
    expect(getUILanguage).toHaveBeenCalledTimes(1)

    await expect(sendTiktokShortcut('video', 'https://www.tiktok.com/@user/video/123'))
      .resolves.toEqual({ ok: false, code: 'unreachable' })

    await expect(savePosterTheme('dark')).resolves.toBeUndefined()
    await expect(readPosterTheme()).resolves.toBe('light')
    await expect(readPendingPoster()).resolves.toBeNull()
    await expect(clearPendingPoster()).resolves.toBeUndefined()
    await expect(savePendingPoster({
      dataUrls: ['data:image/png;base64,AAAA'],
      dataUrl: 'data:image/png;base64,AAAA',
      text: 'opinion',
      sourceUrl: 'https://x.com/a/status/1',
      theme: 'light',
      createdAt: Date.now(),
    })).rejects.toThrow()
  })

  it('guards safeInvokeSendResponse, media-hover postToBackground, and twitter-poster opinion on invalidated context', async () => {
    expect(() =>
      safeInvokeSendResponse(() => {
        throw invalidContextError()
      }, { ok: true }),
    ).not.toThrow()

    vi.stubGlobal('chrome', {
      get runtime(): never {
        throw invalidContextError()
      },
    })
    const transport = browserTransport(() => hoverCopy('en'))
    await expect(transport.postToBackground({ type: 'CHECK' })).resolves.toBeNull()

    vi.stubGlobal('chrome', {
      runtime: {
        id: 'ext-1',
        sendMessage: vi.fn(() => {
          throw invalidContextError()
        }),
      },
    })
    const opinion = await generateOpinionResult({
      text: 'Original post body',
      author: 'alice',
      locale: 'en',
    })
    expect(opinion.text).toBe('')
    expect(opinion.error).toMatch(/Extension context invalidated/i)
  })
})
