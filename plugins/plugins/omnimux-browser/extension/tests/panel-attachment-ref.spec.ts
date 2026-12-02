// @vitest-environment jsdom
// @ts-ignore
globalThis.IS_REACT_ACT_ENVIRONMENT = true

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
