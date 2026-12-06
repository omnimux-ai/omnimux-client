// @vitest-environment jsdom
// @ts-ignore
globalThis.IS_REACT_ACT_ENVIRONMENT = true

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fc from 'fast-check'
import { MessageImages } from '../src/panel/MessageImages.tsx'
import { PANEL_COPY } from '../src/panel/strings.ts'
import type { PanelApi } from '../src/panel/api.ts'
import type { ProducedAttachmentRef } from '../src/panel/produced-media.ts'

describe('MessageImages session.attachment contract', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    document.body.innerHTML = '<div id="root"></div>'
    container = document.querySelector('#root') as HTMLDivElement
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => { root.unmount() })
    document.body.innerHTML = ''
  })

  it('sends only the Host attachment envelope for generated panel media references (#535)', async () => {
    // For panel image references with required dimensions and an optional file name, the lookup preserves the full Host attachment object and keeps client-only source metadata out of the request.
    const reference = fc.record({
      attachmentId: fc.integer({ min: 1, max: 255 }).map((id) => `att-alpha2-${id}`),
      mediaType: fc.constantFrom('image/png', 'image/jpeg'),
      bytes: fc.integer({ min: 67, max: 8192 }),
      width: fc.integer({ min: 1, max: 800 }),
      height: fc.integer({ min: 1, max: 800 }),
    })
    await fc.assert(fc.asyncProperty(
      reference, fc.constantFrom(undefined, 'frame.png', '参考图.jpeg'), fc.nat(999),
      async (metadata, name, index) => {
        const calls: Array<{ method: string; payload: unknown }> = []
        const attachment = name === undefined ? metadata : { ...metadata, name }
        const ref: ProducedAttachmentRef = { source: 'attachment', ...attachment }
        const sessionId = `sess-alpha2-${index}`
        const api = {
          rpc: async (method: string, payload?: unknown) => {
            calls.push({ method, payload })
            return { attachment, data: 'AAAA' }
          },
        } as unknown as PanelApi

        await act(async () => {
          root.render(createElement(MessageImages, {
            images: [ref],
            sessionId,
            api,
            align: 'start',
            copy: PANEL_COPY.zh,
          }))
        })
        expect(calls).toEqual([{ method: 'session.attachment', payload: { sessionId, attachment } }])
        await act(async () => { root.render(null) })
      },
    ), {
      seed: 535,
      numRuns: 20,
      examples: [[{ attachmentId: 'att-alpha2-1', mediaType: 'image/png', bytes: 67, width: 1, height: 1 }, 'frame.png', 1]],
    })
  })

  it('sends { sessionId, attachment } without top-level attachmentId or client source tag', async () => {
    const calls: Array<{ method: string; payload: unknown }> = []
    const sampleRef: ProducedAttachmentRef = {
      source: 'attachment',
      attachmentId: 'att-alpha2-1',
      mediaType: 'image/png',
      bytes: 67,
      width: 1,
      height: 1,
      name: 'frame.png',
    }
    const api = {
      rpc: async (method: string, payload?: unknown) => {
        calls.push({ method, payload })
        return {
          attachment: {
            attachmentId: sampleRef.attachmentId,
            mediaType: sampleRef.mediaType,
            bytes: sampleRef.bytes,
            width: sampleRef.width,
            height: sampleRef.height,
            name: sampleRef.name,
          },
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        }
      },
    } as unknown as PanelApi

    await act(async () => {
      root.render(createElement(MessageImages, {
        images: [sampleRef],
        sessionId: 'sess-alpha2',
        api,
        align: 'start',
        copy: PANEL_COPY.zh,
      }))
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('session.attachment')
    const payload = calls[0]!.payload as Record<string, unknown>
    expect(payload).toEqual({
      sessionId: 'sess-alpha2',
      attachment: {
        attachmentId: 'att-alpha2-1',
        mediaType: 'image/png',
        bytes: 67,
        width: 1,
        height: 1,
        name: 'frame.png',
      },
    })
    expect('attachmentId' in payload).toBe(false)
    expect('source' in (payload.attachment as Record<string, unknown>)).toBe(false)
  })
})
