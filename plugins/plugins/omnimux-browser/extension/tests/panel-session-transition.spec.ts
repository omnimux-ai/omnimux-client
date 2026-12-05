// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import fc from 'fast-check'
import type { BridgeState } from '../src/background/bridge.ts'
import type { PanelApi } from '../src/panel/api.ts'
import { type ServerFrame } from 'omnimux-browser/src/protocol.ts'

let panelApi: PanelApi

vi.mock('../src/panel/api.ts', () => ({
  connectPanel: (): PanelApi => panelApi,
}))

import { App } from '../src/panel/App.tsx'
import { QuestionCard } from '../src/panel/QuestionCard.tsx'
import { PANEL_COPY } from '../src/panel/strings.ts'

describe('panel session transitions', () => {
  let root: Root
  let onStatus: ((
    state: BridgeState,
    caps: null,
    boundSettings?: { bridgeUrl: string; token: string },
    connection?: { id: string; url: string },
    pairingOutcome?: { state: 'cancelled' | 'expired' },
  ) => void) | undefined
  let onResumeHint: ((sessionId: string | null) => void) | undefined
  let onEvent: ((frame: ServerFrame) => void) | undefined
  let rpc: Mock<(method: string, payload?: unknown) => Promise<unknown>>

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    HTMLElement.prototype.scrollTo = vi.fn()
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async () => ({ dshSettings: { autoResumeSession: false } })),
        },
      },
      windows: { getCurrent: vi.fn(async () => ({ id: 1 })) },
    })

    rpc = vi.fn(async (method: string, _payload?: unknown) => {
      if (method === 'session.create') return { sessionId: 'session-current' }
      if (method === 'session.history') return { events: [] }
      if (method === 'session.list') {
        return {
          items: [
            { sessionId: 'session-current', updatedAt: 2, running: false, blank: false },
            { sessionId: 'session-saved', updatedAt: 1, running: false, blank: false },
          ],
        }
      }
      throw new Error(`unexpected RPC: ${method}`)
    })
    const unsubscribe = (): void => {}
    panelApi = {
      rpc: async <T = unknown>(method: string, payload?: unknown): Promise<T> =>
        await rpc(method, payload) as T,
      respond: vi.fn(async () => undefined),
      onStatus: vi.fn((callback) => { onStatus = callback; return unsubscribe }),
      onEvent: vi.fn((callback) => { onEvent = callback; return unsubscribe }),
      onApprovalRequest: vi.fn(() => unsubscribe),
      onApprovalResolved: vi.fn(() => unsubscribe),
      onTabAffinity: vi.fn(() => unsubscribe),
      onSelection: vi.fn(() => unsubscribe),
      onMediaAttach: vi.fn(() => unsubscribe),
      onSessionResumeHint: vi.fn((callback) => { onResumeHint = callback; return unsubscribe }),
      onTaskLocate: vi.fn(() => () => {}),
      respondToApproval: vi.fn(async () => {}),
      resolveTabAffinity: vi.fn(async () => {}),
      rebindTabAffinity: vi.fn(async () => {}),
      clearSelection: vi.fn(async () => {}),
      registerWindow: vi.fn(async () => {}),
      setActiveSession: vi.fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('runtime port unavailable')),
      updateSettings: vi.fn(async () => {}),
      requestStatus: vi.fn(async () => {}),
    }

    root = createRoot(document.querySelector('#root')!)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function renderConnected(hint: string | null): Promise<void> {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      onStatus?.('connected', null)
      onResumeHint?.(hint)
    })
  }

  it('lets an empty provisional panel open its icon picker and change each admitted preset (#568)', async () => {
    // For each ordinary initial permission preset of a connected provisional session, the empty composer shows an enabled icon picker and clicking the other preset updates the choice before any prompt.
    const presets = [
      { value: 'read-only', name: 'Read only' },
      { value: 'workspace-write', name: 'Workspace' },
    ]
    const original = rpc.getMockImplementation()!
    panelApi.setActiveSession = vi.fn(async () => {})
    for (const initial of presets) {
      let current = initial.value
      const other = presets.find(({ value }) => value !== initial.value)!
      rpc.mockClear()
      rpc.mockImplementation(async (method, payload) => {
        if (method === 'session.permissions') {
          return { current, routable: true, provisional: true, options: presets, defaultOptions: presets }
        }
        if (method === 'session.setPermission') {
          current = (payload as { preset: string }).preset
          return { preset: current, result: { kind: 'success' } }
        }
        return original(method, payload)
      })
      await renderConnected('session-current')
      try {
        await vi.waitFor(() => {
          expect(rpc).toHaveBeenCalledWith('session.permissions', { sessionId: 'session-current' })
        })
        const trigger = document.querySelector<HTMLButtonElement>('.composer-chip-trigger')!
        expect(trigger).not.toBeNull()
        expect(trigger.disabled).toBe(false)
        expect(trigger.querySelector('svg')).not.toBeNull()
        expect(trigger.textContent?.trim()).toBe('')
        expect(trigger.dataset.preset).toBe(current)
        await act(async () => { trigger.click() })
        const button = document.querySelector<HTMLButtonElement>(
          `.composer-chip-menu [role="option"]:has([data-preset="${other.value}"])`,
        )!
        expect(button).not.toBeNull()
        await act(async () => { button.click() })
        expect(trigger.dataset.preset).toBe(other.value)
        expect(rpc).toHaveBeenCalledWith('session.setPermission', { sessionId: 'session-current', preset: other.value })
        expect(rpc.mock.calls.some(([method]) => method === 'session.prompt')).toBe(false)
      } finally {
        await act(async () => { root.render(null) })
      }
    }
  })

  it('keeps the reconnect stream suffix when history resolves late, then shows only the durable settlement', async () => {
    let finishHistory: ((history: unknown) => void) | undefined
    const historyPromise = new Promise((resolve) => { finishHistory = resolve })
    const original = rpc.getMockImplementation()!
    rpc.mockImplementation(async (method, payload) => method === 'session.history' ? historyPromise : original(method, payload))
    const baseline = { revision: 2, activeAttempt: {
      attemptId: 'attempt-1', turn: 0, step: 0, startedAfterSeq: 4, nextIndex: 1,
      stream: [{ type: 'text-chunks', index: 0, time0: 1, dt: [], texts: ['Hello'] }],
    } }
    await renderConnected(null)
    const emit = (method: string, payload: unknown): void => {
      onEvent?.({ t: 'event', frame: { rpcId: 'event-1', method, payload } })
    }
    await act(async () => {
      emit('session/assistant-stream', { sessionId: 'session-current', snapshotId: 'snapshot-1', frame: { type: 'snapshot', baseline } })
      emit('session/assistant-stream', { sessionId: 'session-current', frame: {
        type: 'chunk', attemptId: 'attempt-1', revision: 3, index: 1, time: 2,
        chunk: { type: 'text-delta', index: 0, text: ' world' },
      } })
    })
    expect(document.querySelector('.row.assistant')?.textContent?.trim()).toBe('Hello world')
    await act(async () => {
      emit('session/event', { sessionId: 'session-current', event: {
        type: 'assistant/message', seq: 5, surfaceOp: 'append', data: {
          turn: 0, step: 0, message: { content: [{ type: 'text', text: 'Hello world!' }] },
        },
      } })
      emit('session/assistant-stream', { sessionId: 'session-current', frame: {
        type: 'end', attemptId: 'attempt-1', revision: 4, index: 2,
        outcome: { kind: 'committed', seq: 5, eventType: 'assistant/message' },
      } })
    })
    expect(document.querySelectorAll('.row.assistant')).toHaveLength(1)
    expect(document.querySelector('.row.assistant')?.textContent?.trim()).toBe('Hello world!')
    await act(async () => { finishHistory?.({ events: [], snapshotId: 'snapshot-1', assistantStream: baseline }) })
    expect(document.querySelectorAll('.row.assistant')).toHaveLength(1)
    expect(document.querySelector('.row.assistant')?.textContent?.trim()).toBe('Hello world!')
  })

  it.each([
    { state: 'omits assistantStream', assistantStream: undefined, activeText: undefined },
    { state: 'has no active attempt', assistantStream: { revision: 4 }, activeText: undefined },
    { state: 'has a new active attempt', assistantStream: {
      revision: 6,
      activeAttempt: {
        attemptId: 'attempt-new', turn: 1, step: 0, startedAfterSeq: 5, nextIndex: 1,
        stream: [{ type: 'text-chunks', index: 0, time0: 3, dt: [], texts: ['New response in progress'] }],
      },
    }, activeText: 'New response in progress' },
  ])('replaces a cached partial response on revisit when history $state', async ({ assistantStream, activeText }) => {
    panelApi.setActiveSession = vi.fn(async () => {})
    let currentHistoryReads = 0
    const original = rpc.getMockImplementation()!
    rpc.mockImplementation(async (method, payload) => {
      if (method === 'session.history' && (payload as { sessionId: string }).sessionId === 'session-current') {
        currentHistoryReads += 1
        if (currentHistoryReads > 1) {
          return {
            events: [{ event: { type: 'assistant/message', seq: 5, surfaceOp: 'append', data: {
              turn: 0, step: 0, message: { content: [{ type: 'text', text: 'Settled while away' }] },
            } } }],
            ...(assistantStream === undefined ? {} : { assistantStream }),
          }
        }
      }
      return original(method, payload)
    })
    await renderConnected(null)
    await act(async () => {
      onEvent?.({ t: 'event', frame: { rpcId: 'opening', method: 'session/assistant-stream', payload: {
        sessionId: 'session-current', snapshotId: 'old-follower',
        frame: { type: 'snapshot', baseline: { revision: 2, activeAttempt: {
          attemptId: 'attempt-old', turn: 0, step: 0, startedAfterSeq: 4, nextIndex: 1,
          stream: [{ type: 'text-chunks', index: 0, time0: 1, dt: [], texts: ['Stale partial response'] }],
        } } },
      } } })
    })
    expect(document.querySelector('.row.assistant')?.textContent?.trim()).toBe('Stale partial response')

    const selectSession = async (index: number): Promise<void> => {
      await act(async () => { document.querySelector<HTMLButtonElement>('.session-menu-trigger')!.click() })
      const sessions = document.querySelectorAll<HTMLButtonElement>('.session-list li > button')
      expect(sessions).toHaveLength(2)
      await act(async () => { sessions[index]!.click() })
    }
    await selectSession(1)
    expect(panelApi.setActiveSession).toHaveBeenLastCalledWith('session-saved')
    expect(document.querySelector('.row.assistant')).toBeNull()

    // The old follower stops on switch; only the next history RPC reports what
    // settled while this session was inactive, before any fresh stream opening.
    await selectSession(0)
    expect(panelApi.setActiveSession).toHaveBeenLastCalledWith('session-current')
    expect(currentHistoryReads).toBe(2)
    const assistantTexts = [...document.querySelectorAll('.row.assistant')].map(row => row.textContent?.trim())
    expect(assistantTexts).toEqual([
      'Settled while away',
      ...(activeText === undefined ? [] : [activeText]),
    ])
  })

  it('waits for the matching stream baseline when a replacement history RPC arrives first', async () => {
    await renderConnected(null)
    const emit = (snapshotId: string, baseline: unknown): void => {
      onEvent?.({ t: 'event', frame: { rpcId: 'stream', method: 'session/assistant-stream',
        payload: { sessionId: 'session-current', snapshotId, frame: { type: 'snapshot', baseline } },
      } })
    }
    await act(async () => { emit('opening', { revision: 0 }) })
    const original = rpc.getMockImplementation()!
    rpc.mockImplementation(async (method, payload) => method === 'session.history' ? {
      snapshotId: 'replacement', assistantStream: { revision: 4 },
      events: [{ event: { type: 'assistant/message', seq: 5, data: {
        message: { content: [{ type: 'text', text: 'Recovered response' }] },
      } } }],
    } : original(method, payload))
    await act(async () => {
      onEvent?.({ t: 'event', frame: { rpcId: 'gap', method: 'session/assistant-stream', payload: {
        sessionId: 'session-current', frame: {
          type: 'chunk', attemptId: 'missing', revision: 3, index: 1,
          chunk: { type: 'text-delta', index: 0, text: 'suffix without prefix' },
        },
      } } })
    })
    expect(rpc.mock.calls.filter(([method]) => method === 'session.history')).toHaveLength(2)
    expect(document.querySelector('.row.assistant')).toBeNull()
    await act(async () => { emit('replacement', { revision: 4 }) })
    expect(document.querySelector('.row.assistant')?.textContent?.trim()).toBe('Recovered response')
  })

  it('automatically restores only a valid contextual hint', async () => {
    const storageGet = chrome.storage.local.get as unknown as Mock
    storageGet.mockResolvedValue({ dshSettings: { autoResumeSession: true } })
    rpc.mockImplementation(async (method: string, payload?: unknown) => {
      if (method === 'session.list') {
        return { items: [
          { sessionId: 'session-page', updatedAt: 2, running: true, blank: true },
          { sessionId: 'session-global', updatedAt: 1, running: false, blank: false },
        ] }
      }
      if (method === 'workspace.list') return { archivedSessionIds: [] }
      if (method === 'session.history') return { events: [], sessionId: (payload as { sessionId?: string }).sessionId }
      if (method === 'session.create') return { sessionId: 'session-new' }
      throw new Error(`unexpected RPC: ${method}`)
    })
    panelApi.setActiveSession = vi.fn(async () => {})

    await renderConnected('session-page')

    await vi.waitFor(() => { expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-page') })
    expect(rpc).not.toHaveBeenCalledWith('session.create', {})
  })

  it('creates a new session for a stale hint without falling back to global history', async () => {
    const storageGet = chrome.storage.local.get as unknown as Mock
    storageGet.mockResolvedValue({ dshSettings: { autoResumeSession: true } })
    rpc.mockImplementation(async (method: string) => {
      if (method === 'session.list') {
        return { items: [{ sessionId: 'session-global', updatedAt: 9, running: false, blank: false }] }
      }
      if (method === 'workspace.list') return { archivedSessionIds: [] }
      if (method === 'session.create') return { sessionId: 'session-new' }
      if (method === 'session.history') return { events: [] }
      throw new Error(`unexpected RPC: ${method}`)
    })
    panelApi.setActiveSession = vi.fn(async () => {})

    await renderConnected('session-missing')

    await vi.waitFor(() => { expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-new', true) })
    expect(panelApi.setActiveSession).not.toHaveBeenCalledWith('session-global')
  })

  it.each([
    ['archived', true, false],
    ['unreadable', false, true],
  ])('creates a new session when the contextual hint is %s', async (_case, archived, historyFails) => {
    const storageGet = chrome.storage.local.get as unknown as Mock
    storageGet.mockResolvedValue({ dshSettings: { autoResumeSession: true } })
    rpc.mockImplementation(async (method: string, payload?: unknown) => {
      if (method === 'session.list') {
        return { items: [{ sessionId: 'session-page', updatedAt: 1, running: false, blank: false }] }
      }
      if (method === 'workspace.list') return { archivedSessionIds: archived ? ['session-page'] : [] }
      if (method === 'session.create') return { sessionId: 'session-new' }
      if (method === 'session.history') {
        if ((payload as { sessionId?: string }).sessionId === 'session-page' && historyFails) throw new Error('missing history')
        return { events: [] }
      }
      throw new Error(`unexpected RPC: ${method}`)
    })
    panelApi.setActiveSession = vi.fn(async () => {})

    await renderConnected('session-page')

    await vi.waitFor(() => { expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-new', true) })
    expect(panelApi.setActiveSession).not.toHaveBeenCalledWith('session-page')
  })

  it('does not scan global history when the current page has no hint', async () => {
    const storageGet = chrome.storage.local.get as unknown as Mock
    storageGet.mockResolvedValue({ dshSettings: { autoResumeSession: true } })
    panelApi.setActiveSession = vi.fn(async () => {})

    await renderConnected(null)

    await vi.waitFor(() => { expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-current', true) })
    expect(rpc).not.toHaveBeenCalledWith('session.list', {})
  })

  it('waits for a fresh contextual hint after a bridge restart', async () => {
    const storageGet = chrome.storage.local.get as unknown as Mock
    storageGet.mockResolvedValue({ dshSettings: { autoResumeSession: true } })
    rpc.mockImplementation(async (method: string) => {
      if (method === 'session.list') {
        return { items: [{ sessionId: 'session-page', updatedAt: 1, running: false, blank: false }] }
      }
      if (method === 'workspace.list') return { archivedSessionIds: [] }
      if (method === 'session.history') return { events: [] }
      if (method === 'session.create') return { sessionId: 'session-after-restart' }
      throw new Error(`unexpected RPC: ${method}`)
    })
    panelApi.setActiveSession = vi.fn(async () => {})
    await renderConnected('session-page')
    await vi.waitFor(() => { expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-page') })

    await act(async () => { onStatus?.('stopped', null) })
    await act(async () => { onStatus?.('connected', null) })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect(panelApi.setActiveSession).toHaveBeenCalledTimes(1)

    await act(async () => { onResumeHint?.(null) })
    await vi.waitFor(() => {
      expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-after-restart', true)
    })
  })

  it('releases the controls and surfaces an activation failure', async () => {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      onStatus?.('connected', null)
      onResumeHint?.(null)
    })
    await vi.waitFor(() => {
      expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-current', true)
    })

    const sessionMenu = document.querySelector<HTMLButtonElement>('.session-menu-trigger')!
    const originalSessionTitle = sessionMenu.textContent
    await act(async () => { sessionMenu.click() })
    await vi.waitFor(() => {
      expect(document.querySelectorAll('.session-list li > button')).toHaveLength(2)
    })

    const savedSession = document.querySelectorAll<HTMLButtonElement>('.session-list li > button')[1]
    await act(async () => { savedSession.click() })
    await vi.waitFor(() => {
      expect(document.querySelector('.error')?.textContent).toBe('runtime port unavailable')
    })

    expect(sessionMenu.disabled).toBe(false)
    expect(document.querySelector<HTMLButtonElement>('.new-session-trigger')?.disabled).toBe(false)
    expect(savedSession.disabled).toBe(false)
    expect(sessionMenu.textContent).toBe(originalSessionTitle)
  })

  it('allows starting a new session while current session is working', async () => {
    let onEventCallback: ((frame: any) => void) | undefined
    panelApi.onEvent = vi.fn((callback) => { onEventCallback = callback; return () => {} })
    panelApi.setActiveSession = vi.fn().mockResolvedValue(undefined)

    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      onStatus?.('connected', null)
      onResumeHint?.(null)
    })
    await vi.waitFor(() => {
      expect(panelApi.setActiveSession).toHaveBeenCalledWith('session-current', true)
    })

    await act(async () => {
      onEventCallback?.({
        t: 'event',
        frame: {
          type: 'event',
          payload: {
            sessionId: 'session-current',
            event: { type: 'turn/start', seq: 1 },
          },
        },
      })
    })

    const newSessionButton = document.querySelector<HTMLButtonElement>('.new-session-trigger')!
    expect(newSessionButton.disabled).toBe(false)

    await act(async () => { newSessionButton.click() })
    await vi.waitFor(() => {
      expect(panelApi.setActiveSession).toHaveBeenCalledTimes(2)
    })
    expect(panelApi.rebindTabAffinity).not.toHaveBeenCalled()
  })

  it('keeps following arriving rows and stops only when the reader scrolls up', async () => {
    await renderConnected(null)
    const messages = document.querySelector<HTMLDivElement>('.messages')!
    let scrollHeight = 1000
    let scrollTop = 400
    Object.defineProperties(messages, {
      scrollHeight: { get: () => scrollHeight, configurable: true },
      clientHeight: { get: () => 600, configurable: true },
      scrollTop: { get: () => scrollTop, configurable: true },
    })
    messages.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
      const top = typeof options === 'object' && options !== null ? (options.top ?? 0) : 0
      const behavior = typeof options === 'object' && options !== null ? options.behavior : undefined
      const destination = Math.min(top, scrollHeight - 600)
      scrollTop = behavior === 'instant' ? destination : scrollTop + 1
      messages.dispatchEvent(new Event('scroll'))
    }) as typeof messages.scrollTo

    const append = async (seq: number): Promise<void> => {
      await act(async () => {
        scrollHeight += 200
        onEvent?.({
          t: 'event',
          frame: {
            rpcId: `row-${seq}`,
            method: 'session/event',
            payload: {
              sessionId: 'session-current',
              event: {
                type: 'assistant/message',
                seq,
                surfaceOp: 'append',
                data: {
                  turn: seq,
                  step: 0,
                  message: { content: [{ type: 'text', text: `Message ${seq}` }] },
                },
              },
            },
          },
        })
      })
    }

    await append(1)
    await append(2)
    expect(scrollTop).toBe(scrollHeight - 600)
    expect(document.querySelector('.scroll-to-bottom')).toBeNull()

    await act(async () => {
      scrollTop -= 200
      messages.dispatchEvent(new Event('scroll'))
    })
    const readingPosition = scrollTop
    await append(3)
    expect(scrollTop).toBe(readingPosition)

    const jump = document.querySelector<HTMLButtonElement>('.scroll-to-bottom')!
    expect(jump).not.toBeNull()
    await act(async () => { jump.click() })
    expect(messages.scrollTo).toHaveBeenLastCalledWith({ top: scrollHeight, behavior: 'smooth' })
  })

  it('preserves reader position through generated transcript updates (#535)', async () => {
    // For successive transcript rows and reader positions on either side of the follow threshold, incoming rows move a follower to the bottom and preserve a reader's position while scrolled farther up.
    const updates = fc.array(fc.record({
      rowHeight: fc.integer({ min: 16, max: 280 }),
      distanceFromBottom: fc.integer({ min: 0, max: 240 }),
    }), { minLength: 1, maxLength: 5 })
    panelApi.setActiveSession = vi.fn(async () => {})
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: 320, max: 720 }), updates, async (clientHeight, changes) => {
        await renderConnected(null)
        const messages = document.querySelector<HTMLDivElement>('.messages')!
        let scrollHeight = 1000
        let scrollTop = scrollHeight - clientHeight
        Object.defineProperties(messages, {
          scrollHeight: { get: () => scrollHeight, configurable: true },
          clientHeight: { get: () => clientHeight, configurable: true },
          scrollTop: { get: () => scrollTop, configurable: true },
        })
        messages.scrollTo = vi.fn((options?: ScrollToOptions | number) => {
          const top = typeof options === 'object' ? options.top ?? 0 : 0
          scrollTop = Math.min(top, scrollHeight - clientHeight)
          messages.dispatchEvent(new Event('scroll'))
        }) as typeof messages.scrollTo

        try {
          for (const [index, { rowHeight, distanceFromBottom }] of changes.entries()) {
            scrollTop = scrollHeight - clientHeight - distanceFromBottom
            await act(async () => { messages.dispatchEvent(new Event('scroll')) })
            const readingPosition = scrollTop
            const seq = index + 1
            await act(async () => {
              scrollHeight += rowHeight
              onEvent?.({
                t: 'event',
                frame: {
                  rpcId: `generated-row-${seq}`,
                  method: 'session/event',
                  payload: {
                    sessionId: 'session-current',
                    event: {
                      type: 'assistant/message',
                      seq,
                      surfaceOp: 'append',
                      data: {
                        turn: seq,
                        step: 0,
                        message: { content: [{ type: 'text', text: `Message ${seq}` }] },
                      },
                    },
                  },
                },
              })
            })
            const follows = distanceFromBottom <= 48
            expect(messages.textContent).toContain(`Message ${seq}`)
            expect(scrollTop).toBe(follows ? scrollHeight - clientHeight : readingPosition)
            expect(Boolean(document.querySelector('.scroll-to-bottom'))).toBe(!follows)
          }
        } finally {
          await act(async () => { root.render(null) })
        }
      },
    ), {
      seed: 535,
      numRuns: 16,
      examples: [[600, [
        { rowHeight: 200, distanceFromBottom: 0 },
        { rowHeight: 200, distanceFromBottom: 200 },
        { rowHeight: 50, distanceFromBottom: 48 },
        { rowHeight: 50, distanceFromBottom: 49 },
      ]]],
    })
  })

  it('renders QuestionCard legend for screen readers and prompt in normal flow', async () => {
    await renderConnected(null)
    await act(async () => {
      onEvent?.({
        t: 'event',
        frame: {
          rpcId: 'q-rpc-1',
          method: 'question/requested',
          payload: {
            rpcId: 'q-rpc-1',
            sessionId: 'session-current',
            questions: [{
              id: 'mode',
              header: 'Tab',
              question: 'Which tab should the assistant use?',
              detail: 'Choose carefully',
              options: [
                { label: 'Current tab' },
                { label: 'Background tab' },
              ],
            }],
          },
        },
      } as unknown as ServerFrame)
    })

    const legend = document.querySelector<HTMLLegendElement>('.question-item legend.question-legend')
    const prompt = document.querySelector<HTMLDivElement>('.question-item .question-prompt')
    expect(legend?.textContent).toBe('Tab Which tab should the assistant use? Choose carefully')
    expect(prompt?.getAttribute('aria-hidden')).toBe('true')
    expect(prompt?.textContent).toContain('Which tab should the assistant use?')
  })

  it('keeps generated question names accessible with a separate visible prompt (#535)', () => {
    // For one or more questions with optional headers and details, every fieldset has the full ordered legend and a separately rendered prompt hidden from duplicate screen reader announcement.
    const shape = fc.array(fc.record({ hasHeader: fc.boolean(), hasDetail: fc.boolean() }), { minLength: 1, maxLength: 4 })
    fc.assert(fc.property(shape, (items) => {
      const questions = items.map(({ hasHeader, hasDetail }, index) => ({
        id: `question-${index}`,
        question: `Which tab ${index + 1}?`,
        ...(hasHeader ? { header: 'Tab' } : {}),
        ...(hasDetail ? { detail: 'Choose carefully' } : {}),
        options: [{ label: 'Current tab' }, { label: 'Background tab' }],
      }))
      const container = document.createElement('div')
      container.innerHTML = renderToStaticMarkup(createElement(QuestionCard, {
        question: { rpcId: 'question-rpc', sessionId: 'session-current', questions },
        copy: PANEL_COPY.en,
        submitting: false,
        onAnswer() {},
        onDismiss() {},
      }))
      const fieldsets = [...container.querySelectorAll('fieldset')]
      expect(fieldsets).toHaveLength(questions.length)
      for (const [index, item] of questions.entries()) {
        const expectedName = [
          ...(questions.length > 1 ? [String(index + 1)] : []),
          ...(item.header ? [item.header] : []),
          item.question,
          ...(item.detail ? [item.detail] : []),
        ].join(' ')
        const fieldset = fieldsets.at(index)!
        expect(fieldset.querySelector('legend')?.textContent).toBe(expectedName)
        const prompt = fieldset.querySelector('.question-prompt')
        expect(prompt?.textContent ?? '').toContain(item.question)
        expect(prompt?.getAttribute('aria-hidden')).toBe('true')
      }
    }), { seed: 535, numRuns: 20, examples: [[[{ hasHeader: true, hasDetail: true }]]] })
  })

  it('shows Continue generating when session/state and conversationContinuation are idle and resumes with empty queue prompt', async () => {
    await renderConnected(null)
    await act(async () => {
      onEvent?.({
        t: 'event',
        frame: {
          rpcId: 'proj-1',
          method: 'session/projection',
          payload: {
            sessionId: 'session-current',
            seq: 8,
            changes: [{ key: 'conversationContinuation', val: 8 }],
          },
        },
      } as unknown as ServerFrame)
      onEvent?.({
        t: 'event',
        frame: {
          rpcId: 'state-1',
          method: 'session/state',
          payload: {
            sessionId: 'session-current',
            cursor: 8,
            active: true,
            running: false,
            queue: [],
            pendingInput: [],
          },
        },
      } as unknown as ServerFrame)
    })

    const btn = document.querySelector<HTMLButtonElement>('.continue-generation')
    expect(btn).not.toBeNull()
    expect(btn?.disabled).toBe(false)

    await act(async () => { btn!.click() })
    expect(rpc).toHaveBeenCalledWith('session.prompt', {
      sessionId: 'session-current',
      mode: 'queue',
      content: [],
    })
  })

  it('settles pairing immediately when status reports cancelled or expired', async () => {
    await act(async () => { root.render(createElement(App)) })
    await act(async () => {
      onStatus?.('stopped', null)
    })
    const pairBtn = document.querySelector<HTMLButtonElement>('.pair-button')!
    expect(pairBtn).not.toBeNull()

    await act(async () => { pairBtn.click() })
    expect(pairBtn.disabled).toBe(true)

    await act(async () => {
      onStatus?.('stopped', null, undefined, undefined, { state: 'cancelled' })
    })
    expect(pairBtn.disabled).toBe(false)
    expect(document.querySelector('.pair-message')?.textContent).toMatch(/cancelled|取消/i)

    await act(async () => { pairBtn.click() })
    await act(async () => {
      onStatus?.('stopped', null, undefined, undefined, { state: 'expired' })
    })
    expect(pairBtn.disabled).toBe(false)
    expect(document.querySelector('.pair-message')?.textContent).toMatch(/expired|过期/i)
  })

  it('prefers real workspaceId over cwd on session.create and falls back to cwd only for custom or default entries', async () => {
    localStorage.setItem('omnimux_default_workspace_id', 'ws-real-1')
    localStorage.setItem('omnimux_default_workspace_name', 'Project Workspace')
    localStorage.setItem('omnimux_default_workspace_path', '/projects/sample-ws')
    try {
      await renderConnected(null)
      expect(rpc).toHaveBeenCalledWith('session.create', { workspaceId: 'ws-real-1' })

      await act(async () => { root.unmount() })
      rpc.mockClear()
      localStorage.setItem('omnimux_default_workspace_id', 'custom-folder-1')
      localStorage.setItem('omnimux_default_workspace_path', '/projects/custom-dir')
      root = createRoot(document.querySelector('#root')!)
      await renderConnected(null)
      expect(rpc).toHaveBeenCalledWith('session.create', { cwd: '/projects/custom-dir' })
    } finally {
      localStorage.clear()
    }
  })
})
