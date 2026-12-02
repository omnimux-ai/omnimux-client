import { CLIPBOARD_WRITE_MESSAGE, type ClipboardWritePayload } from '../shared/clipboard.ts'
import { copyClipboardInDocument } from '../shared/clipboard-document.ts'

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (response: unknown) => void) => {
  const runtimeId = chrome.runtime?.id
  if (runtimeId !== undefined && sender?.id !== runtimeId) return
  if (typeof message !== 'object' || message === null) return
  const request = message as { type?: unknown; target?: unknown; payload?: ClipboardWritePayload }
  if (request.type !== CLIPBOARD_WRITE_MESSAGE || request.target !== 'offscreen' || request.payload === undefined) return
  try {
    sendResponse({ ok: true, outcome: copyClipboardInDocument(request.payload) })
  } catch (error: unknown) {
    sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) })
  }
})
