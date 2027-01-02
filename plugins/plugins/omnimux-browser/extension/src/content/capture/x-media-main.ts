/**
 * X/Twitter MAIN-world passive video-variant observer (`world: "MAIN"`, `document_start`).
 *
 * X delivers progressive `video/mp4` variants inside its own GraphQL responses
 * (`GET`/`POST https://api.x.com/graphql/*`) and initial SSR
 * `<script type="application/json" data-graphql-request-stream>` elements.
 * The isolated content script cannot read those responses or intercept page JS,
 * so this read-only observer extracts only sanitized video variant entries into
 * `<script type="application/json" id="omnimux-x-video-cache">`.
 *
 * Strictly passive: never modifies requests/responses, never injects remote
 * scripts, never reads cookies/tokens, and sends zero network requests.
 *
 * @module
 */

import {
  MAX_CACHED_X_VIDEOS,
  X_PAGE_VIDEO_CACHE_ID,
  extractXVideosFromGraphqlPayload,
  mergeXVideoCache,
  type CachedXVideoEntry,
} from '../media-hover/x-page-video-cache.ts'

const INSTALLED_KEY = '__omnimuxXMediaMainInstalled'
const MAX_CACHE_CHARS = 512 * 1024
const X_GRAPHQL_URL_RE = /^(?:https:\/\/(?:api\.)?(?:x|twitter)\.com)?\/(?:i\/api\/)?graphql\//i
const SSR_SCRIPT_SELECTOR = 'script[data-graphql-request-stream]'

let cache: CachedXVideoEntry[] = []
let flushScheduled = false
const scannedScripts = new WeakSet<Element>()

function isXGraphqlUrl(url: string): boolean {
  return X_GRAPHQL_URL_RE.test(url.trim())
}

function serializeBounded(entries: readonly CachedXVideoEntry[]): string {
  let working = entries
  while (working.length > 0) {
    let serialized: string
    try {
      serialized = JSON.stringify(working)
    } catch (error) {
      console.debug('[omnimux-browser] failed to serialize X video cache:', error)
      return '[]'
    }
    if (serialized.length <= MAX_CACHE_CHARS) return serialized
    const nextLen = Math.floor(working.length * 0.75)
    working = nextLen > 0 ? working.slice(working.length - nextLen) : []
  }
  return '[]'
}

function flushCache(): void {
  flushScheduled = false
  if (cache.length === 0) return
  const root = document.head || document.documentElement
  if (root === null) return
  const existing = document.getElementById(X_PAGE_VIDEO_CACHE_ID)
  let node: HTMLScriptElement
  if (existing instanceof HTMLScriptElement) {
    node = existing
  } else {
    node = document.createElement('script')
    node.type = 'application/json'
    node.id = X_PAGE_VIDEO_CACHE_ID
    root.appendChild(node)
  }
  node.textContent = serializeBounded(cache)
}

function scheduleFlush(): void {
  if (flushScheduled) return
  flushScheduled = true
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(flushCache)
  } else {
    void Promise.resolve().then(flushCache)
  }
}

function ingestText(raw: string): void {
  if (typeof raw !== 'string' || raw.length === 0 || !raw.includes('video_info')) return
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    console.debug('[omnimux-browser] skipped non-JSON X GraphQL payload:', error)
    return
  }
  const incoming = extractXVideosFromGraphqlPayload(parsed)
  if (incoming.length === 0) return
  cache = mergeXVideoCache(cache, incoming, MAX_CACHED_X_VIDEOS)
  scheduleFlush()
}

function scanScriptNode(element: Element): void {
  if (element.localName !== 'script') return
  if (!element.hasAttribute('data-graphql-request-stream')) return
  const text = element.textContent ?? ''
  if (text.length === 0) return
  if (scannedScripts.has(element)) return
  scannedScripts.add(element)
  ingestText(text)
}

function scanExistingSsrScripts(): void {
  for (const script of document.querySelectorAll(SSR_SCRIPT_SELECTOR)) {
    scanScriptNode(script)
  }
}

function observeSsrScripts(): void {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        for (const node of mutation.addedNodes) {
          if (node instanceof Element) {
            if (node.matches(SSR_SCRIPT_SELECTOR)) {
              scanScriptNode(node)
            } else {
              for (const nested of node.querySelectorAll(SSR_SCRIPT_SELECTOR)) {
                scanScriptNode(nested)
              }
            }
          } else if (node.parentElement !== null && node.parentElement.matches(SSR_SCRIPT_SELECTOR)) {
            scanScriptNode(node.parentElement)
          }
        }
      } else if (mutation.type === 'characterData' && mutation.target.parentElement?.matches(SSR_SCRIPT_SELECTOR)) {
        scanScriptNode(mutation.target.parentElement)
      }
    }
  })

  const startTarget = document.documentElement || document
  observer.observe(startTarget, { childList: true, subtree: true, characterData: true })
  if (document.readyState === 'loading') {
    const onDomReady = (): void => {
      document.removeEventListener('DOMContentLoaded', onDomReady)
      scanExistingSsrScripts()
    }
    document.addEventListener('DOMContentLoaded', onDomReady, { once: true })
  }
  scanExistingSsrScripts()
}

function interceptFetch(): void {
  const originalFetch = window.fetch
  if (typeof originalFetch !== 'function') return
  window.fetch = function patchedXFetch(this: unknown, ...args: Parameters<typeof fetch>) {
    const request = args[0]
    const url = typeof request === 'string' ? request : request instanceof Request ? request.url : ''
    const pending = originalFetch.apply(this as never, args)
    if (!isXGraphqlUrl(url)) return pending
    void pending
      .then((response) => {
        if (!response.ok) return ''
        return response.clone().text()
      })
      .then((text) => {
        if (text !== '') ingestText(text)
      })
      .catch((error) => {
        console.debug('[omnimux-browser] X fetch capture skipped:', error)
      })
    return pending
  }
}

function interceptXhr(): void {
  const proto = XMLHttpRequest.prototype
  const originalOpen = proto.open
  const originalSend = proto.send
  proto.open = function patchedXOpen(this: XMLHttpRequest, ...args: unknown[]) {
    ;(this as unknown as { __omnimuxXUrl?: string }).__omnimuxXUrl = String(args[1] ?? '')
    return (originalOpen as (...rest: unknown[]) => void).apply(this, args as never)
  }
  proto.send = function patchedXSend(this: XMLHttpRequest, ...args: unknown[]) {
    this.addEventListener('load', () => {
      const url = (this as unknown as { __omnimuxXUrl?: string }).__omnimuxXUrl ?? ''
      if (!isXGraphqlUrl(url)) return
      if (this.responseType !== '' && this.responseType !== 'text') return
      const text = this.responseText
      if (typeof text === 'string' && text.length > 0) ingestText(text)
    })
    return (originalSend as (...rest: unknown[]) => void).apply(this, args as never)
  }
}

function install(): void {
  const target = globalThis as Record<string, unknown>
  if (target[INSTALLED_KEY] === true) return
  target[INSTALLED_KEY] = true
  try {
    interceptFetch()
    interceptXhr()
    observeSsrScripts()
  } catch (error) {
    console.debug('[omnimux-browser] X media main observer failed to initialize:', error)
  }
}

install()
