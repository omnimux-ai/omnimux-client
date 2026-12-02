import { sanitizeClipboardHtml } from '../shared/clipboard.ts'

export interface PastePayload {
  text: string
  html?: string
}

export function createPasteEvent(payload: PastePayload): ClipboardEvent {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', payload.text)
  if (payload.html !== undefined) clipboardData.setData('text/html', sanitizeClipboardHtml(payload.html))
  return new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
}

export function dispatchPaste(target: Element, payload: PastePayload): boolean {
  const event = createPasteEvent(payload)
  target.dispatchEvent(event)
  return event.defaultPrevented
}
