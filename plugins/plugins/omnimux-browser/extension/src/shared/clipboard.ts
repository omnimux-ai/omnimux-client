import DOMPurify from 'dompurify'

/** Preserve rich formatting on paste while stripping executable tags and forms. */
export function sanitizeClipboardHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'textarea', 'template', 'noscript'],
    FORBID_ATTR: ['srcdoc', 'formaction'],
  })
}

export interface ClipboardWritePayload {
  text: string
  html?: string
}

export const CLIPBOARD_WRITE_MESSAGE = 'OMNIMUX_CLIPBOARD_WRITE'

export interface ClipboardWriteOutcome {
  rich: boolean
  plainDerived: boolean
  plainText: string
}

export const OFFSCREEN_CLIPBOARD_URL = 'offscreen/index.html'
