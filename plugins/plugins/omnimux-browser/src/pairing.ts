/**
 * One-click pairing: the host's own page approves a pending request, and the
 * extension picks the token up from a loopback poll.
 *
 * The bridge token stays the only admission credential (BROWSER-01). What this
 * module replaces is the *delivery*: instead of a code the user retypes, the
 * host serves a page with a single 「确认授权」 button. Only that page's own
 * origin may approve — a different site cannot forge an Origin — so a hostile
 * page can neither approve a request nor read the token.
 *
 * @module
 */

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { PairingPendingInfo } from './protocol.ts'

/** How long one pending request stays approvable. */
export const PAIRING_TTL_MS = 120_000

/** One pending authorization. */
export interface PairingRequest {
  readonly id: string
  csrfToken: string
  readonly expiresAt: number
  approved: boolean
  cancelled: boolean
  consumed: boolean
  lastRevealedAt: number
}

/** Poll answer for the extension. */
export type PairingPoll = 'pending' | 'approved' | 'cancelled' | 'expired' | 'unknown'

/** Injectable clock and id source, so tests never depend on wall time. */
export interface PairingDeps {
  now?: () => number
  mintId?: () => string
  mintCsrfToken?: () => string
}

/** Constant-time id comparison; ids are equal-length UUIDs. */
function sameId(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  if (left.length !== right.length || left.length === 0) return false
  return timingSafeEqual(left, right)
}

const MAX_DECIDED_HISTORY = 16

/**
 * The host's pending pairing requests.
 *
 * One live request at a time is enough — a new request supersedes the previous
 * one — and each is single-use: an approval without a poll, or a poll without
 * an approval, simply reads as `unknown`.
 */
export class PairingRequests {
  private current: PairingRequest | null = null
  private readonly decided = new Map<string, { status: 'approved' | 'cancelled'; expiresAt: number }>()
  private readonly now: () => number
  private readonly mintId: () => string
  private readonly mintCsrfToken: () => string

  constructor(deps: PairingDeps = {}) {
    this.now = deps.now ?? (() => Date.now())
    this.mintId = deps.mintId ?? (() => randomUUID())
    this.mintCsrfToken = deps.mintCsrfToken ?? (() => randomBytes(24).toString('base64url'))
  }

  private pruneDecided(now: number): void {
    for (const [id, entry] of this.decided) {
      if (now >= entry.expiresAt) this.decided.delete(id)
    }
    while (this.decided.size > MAX_DECIDED_HISTORY) {
      const oldestKey = this.decided.keys().next().value
      if (oldestKey === undefined) break
      this.decided.delete(oldestKey)
    }
  }

  private recordDecision(id: string, status: 'approved' | 'cancelled', expiresAt: number): void {
    const now = this.now()
    this.pruneDecided(now)
    if (now >= expiresAt) return
    this.decided.set(id, { status, expiresAt })
    this.pruneDecided(now)
  }

  private findDecided(id: string): 'approved' | 'cancelled' | null {
    const now = this.now()
    this.pruneDecided(now)
    for (const [entryId, entry] of this.decided) {
      if (sameId(entryId, id) && now < entry.expiresAt) return entry.status
    }
    return null
  }

  /** Open a fresh request, invalidating any previous one. */
  create(): PairingRequest {
    this.current = {
      id: this.mintId(),
      csrfToken: this.mintCsrfToken(),
      expiresAt: this.now() + PAIRING_TTL_MS,
      approved: false,
      cancelled: false,
      consumed: false,
      lastRevealedAt: 0,
    }
    return this.current
  }

  /**
   * Claim a rate-limited desktop reveal for a live pending request.
   * Returns true only when active and outside the cooldown window.
   */
  claimReveal(id: string, cooldownMs = 2_000): boolean {
    const request = this.live(id)
    if (request === null || request.approved || request.cancelled) return false
    const now = this.now()
    if (now - request.lastRevealedAt < cooldownMs) return false
    request.lastRevealedAt = now
    return true
  }

  /** The live request with this id, or null when unknown, expired or consumed. */
  private live(id: string): PairingRequest | null {
    const request = this.current
    if (request === null || request.consumed) return null
    if (!sameId(request.id, id)) return null
    if (this.now() >= request.expiresAt) return null
    return request
  }

  /** Read the anti-CSRF token bound to a live pending request, for embedding in the Host approval page. */
  csrfTokenFor(id: string): string | null {
    const request = this.live(id)
    if (request === null || request.approved || request.cancelled || request.csrfToken === '') return null
    return request.csrfToken
  }

  /**
   * Approve one pending request, as the host's own page does.
   *
   * @param id - the request id the page was opened with.
   * @param csrfToken - optional per-request anti-CSRF token; validated in constant time when provided.
   * @returns true when a live pending request was approved.
   */
  approve(id: string, csrfToken?: string): boolean {
    const request = this.live(id)
    if (request === null || request.approved || request.cancelled) return false
    if (csrfToken !== undefined && (request.csrfToken === '' || !sameId(request.csrfToken, csrfToken))) return false
    request.approved = true
    request.csrfToken = ''
    this.recordDecision(request.id, 'approved', request.expiresAt)
    return true
  }

  private decidedOutcome(id: string): 'already-approved' | 'already-cancelled' | 'unknown' {
    const decided = this.hostState(id)
    if (decided === 'approved') return 'already-approved'
    if (decided === 'cancelled') return 'already-cancelled'
    return 'unknown'
  }

  /**
   * Approve a live pending request only when the bound one-time CSRF token matches.
   * Invalidates the CSRF token on first decision so it cannot be replayed or flipped.
   */
  approveWithCsrf(id: string, csrfToken: string): 'ok' | 'invalid-csrf' | 'already-approved' | 'already-cancelled' | 'unknown' {
    const current = this.current
    if (current !== null && sameId(current.id, id) && this.now() < current.expiresAt && !current.approved && !current.cancelled && !current.consumed) {
      if (csrfToken === '' || current.csrfToken === '' || !sameId(current.csrfToken, csrfToken)) return 'invalid-csrf'
      current.approved = true
      current.csrfToken = ''
      this.recordDecision(current.id, 'approved', current.expiresAt)
      return 'ok'
    }
    return this.decidedOutcome(id)
  }

  /**
   * Cancel one pending request, as the host's own page does.
   *
   * @param id - the request id the page was opened with.
   * @param csrfToken - optional per-request anti-CSRF token; validated in constant time when provided.
   * @returns true when a live pending request was cancelled.
   */
  cancel(id: string, csrfToken?: string): boolean {
    const request = this.live(id)
    if (request === null || request.approved || request.cancelled) return false
    if (csrfToken !== undefined && (request.csrfToken === '' || !sameId(request.csrfToken, csrfToken))) return false
    request.cancelled = true
    request.csrfToken = ''
    this.recordDecision(request.id, 'cancelled', request.expiresAt)
    return true
  }

  /**
   * Cancel a live pending request only when the bound one-time CSRF token matches.
   * Invalidates the CSRF token on first decision so it cannot be replayed or flipped.
   */
  cancelWithCsrf(id: string, csrfToken: string): 'ok' | 'invalid-csrf' | 'already-approved' | 'already-cancelled' | 'unknown' {
    const current = this.current
    if (current !== null && sameId(current.id, id) && this.now() < current.expiresAt && !current.approved && !current.cancelled && !current.consumed) {
      if (csrfToken === '' || current.csrfToken === '' || !sameId(current.csrfToken, csrfToken)) return 'invalid-csrf'
      current.cancelled = true
      current.csrfToken = ''
      this.recordDecision(current.id, 'cancelled', current.expiresAt)
      return 'ok'
    }
    return this.decidedOutcome(id)
  }

  /** Read decision state for the host pairing UI even after extension token consumption. */
  hostState(id: string): PairingPoll {
    const request = this.current
    if (request !== null && sameId(request.id, id)) {
      if (this.now() >= request.expiresAt) return 'expired'
      if (request.approved) return 'approved'
      if (request.cancelled) return 'cancelled'
      if (!request.consumed) return 'pending'
    }
    const prev = this.findDecided(id)
    if (prev !== null) return prev
    return 'unknown'
  }

  /** Return the live pending request with its one-time CSRF token for the authenticated Host overlay. */
  pendingForHost(): PairingPendingInfo | null {
    const request = this.current
    if (request === null || request.consumed || request.approved || request.cancelled) return null
    if (request.csrfToken === '' || this.now() >= request.expiresAt) return null
    return {
      requestId: request.id,
      code: shortCode(request.id),
      csrfToken: request.csrfToken,
      expiresAt: request.expiresAt,
    }
  }

  /** Read the state the extension polls for. */
  poll(id: string): PairingPoll {
    const request = this.current
    if (request !== null && !request.consumed && sameId(request.id, id) && this.now() >= request.expiresAt) {
      return 'expired'
    }
    const live = this.live(id)
    if (live === null) return 'unknown'
    if (live.cancelled) return 'cancelled'
    return live.approved ? 'approved' : 'pending'
  }

  /** Mark the token as delivered, so the id cannot be polled twice. */
  consume(id: string): void {
    const live = this.live(id)
    if (live !== null) live.consumed = true
  }

  /** Forget the current request and clear host decision history. */
  reset(): void {
    this.current = null
    this.decided.clear()
  }
}

/**
 * The code both sides show so the user can match them: the tail of the request
 * id, upper-cased. Deterministic, so no extra state has to travel.
 *
 * @param requestId - the opaque request id.
 * @returns six upper-case characters, or the id when it is short.
 */
export function shortCode(requestId: string): string {
  return requestId.slice(-6).toUpperCase()
}

/**
 * Whether an extension-side pairing call may proceed.
 *
 * @param remoteAddress - socket peer address.
 * @param origin - the request's Origin header, when present.
 * @param isLoopback - loopback predicate (injected for tests).
 * @returns true for loopback callers that are not web pages.
 */
const EXTENSION_ORIGIN_RE = /^(?:chrome|moz)-extension:\/\/[a-z0-9-]+$/iu

export function pairingRequestAllowed(
  remoteAddress: string | undefined,
  origin: string | undefined,
  isLoopback: (address: string | undefined) => boolean,
): boolean {
  if (!isLoopback(remoteAddress)) return false
  if (typeof origin === 'string' && !EXTENSION_ORIGIN_RE.test(origin)) return false
  return true
}

/**
 * Whether an approval may proceed: only the host's own page may approve.
 *
 * That page is served from the host's loopback origin, so its `Origin` is
 * exactly `http://127.0.0.1:<port>` or `http://localhost:<port>`. Any other
 * site carries its own origin and is refused, and a page cannot forge this
 * header; DNS-rebinding is covered for the same reason.
 *
 * @param remoteAddress - socket peer address.
 * @param origin - the request's Origin header.
 * @param port - the host's own port.
 * @param isLoopback - loopback predicate (injected for tests).
 * @returns true when this is the host's own approval page.
 */
export function pairingApprovalAllowed(
  remoteAddress: string | undefined,
  origin: string | undefined,
  port: number,
  isLoopback: (address: string | undefined) => boolean,
): boolean {
  if (!isLoopback(remoteAddress)) return false
  if (typeof origin !== 'string') return false
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`
}

/**
 * The pairing page: the code to cross-check, then approve or cancel.
 *
 * The code is shown, never typed — the extension displays the same one, and a
 * match is what tells the user this is the request they just started.
 *
 * @param requestId - the request this page acts on.
 * @param code - the short code the extension is showing.
 * @returns a complete HTML document.
 */
function escapeInlineScriptJson(value: string): string {
  return JSON.stringify(value)
    .replace(/</gu, '\\u003c')
    .replace(/>/gu, '\\u003e')
    .replace(/&/gu, '\\u0026')
    .replace(/\u2028/gu, '\\u2028')
    .replace(/\u2029/gu, '\\u2029')
}

export type PairingPageStatus = 'pending' | 'approved' | 'cancelled' | 'expired' | 'unknown'

export interface PairingPageOptions {
  locale?: string
  expired?: boolean
  status?: PairingPageStatus
  deepLinkUrl?: string | undefined
}

export const SAFE_DESKTOP_PROTOCOL_SCHEME_RE = /^omnimux(?:-[a-z0-9]{1,16})?$/u
export const SAFE_DESKTOP_DEEP_LINK_REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,128}$/u
const SAFE_DESKTOP_DEEP_LINK_RE = /^omnimux(?:-[a-z0-9]{1,16})?:\/\/pair\?request=[A-Za-z0-9_-]{1,128}$/u

/** Accept only validated OmniMux pairing activation links whose scheme and request id match safe bounds. */
export function isSafeDesktopDeepLink(raw: string | undefined): raw is string {
  return typeof raw === 'string' && SAFE_DESKTOP_DEEP_LINK_RE.test(raw)
}

const PAIRING_COPY = {
  zh: {
    title: '配对浏览器扩展',
    label: '请在浏览器扩展中核对授权码',
    hint: '核对一致后即授权此次请求',
    approve: '确认授权',
    cancel: '取消授权',
    approvedDone: '已授权',
    cancelledDone: '已取消授权',
    expired: '此配对请求已过期，请在浏览器扩展中重新发起',
    unauthorized: '授权请求未通过校验，请重试或在扩展中重新发起',
    failed: '请求失败，请检查 OmniMux 桌面端后重试',
    hopTitle: '正在前往授权确认页',
    hopHint: '如果页面没有自动跳转，请点击下方继续',
    hopContinue: '继续',
    desktopTitle: '请在 OmniMux 桌面端确认授权',
    desktopCodeLabel: '授权码',
    desktopHint: '切换到已打开的 OmniMux 桌面端窗口，核对授权码后点击确认授权',
    desktopHintActivated: '已尝试切换至桌面端，核对授权码后点击确认授权',
    desktopSubhint: '若已在当前浏览器登录本机 OmniMux，可点击重新检测',
    openDesktop: '打开 OmniMux 桌面端',
    recheck: '重新检测',
  },
  en: {
    title: 'Pair browser extension',
    label: 'Check the pairing code in the browser extension',
    hint: 'Matching codes confirm you are authorizing this request',
    approve: 'Authorize',
    cancel: 'Cancel',
    approvedDone: 'Authorized',
    cancelledDone: 'Authorization cancelled',
    expired: 'This pairing request has expired. Start again from the browser extension.',
    unauthorized: 'Authorization check failed. Retry or start again from the extension.',
    failed: 'Request failed. Check the OmniMux desktop app and try again.',
    hopTitle: 'Opening pairing confirmation',
    hopHint: 'If this page does not redirect automatically, click Continue below.',
    hopContinue: 'Continue',
    desktopTitle: 'Approve in OmniMux Desktop',
    desktopCodeLabel: 'Pairing code',
    desktopHint: 'Switch to the open OmniMux Desktop window, check the code, and click Authorize.',
    desktopHintActivated: 'Switching to OmniMux Desktop. Check the code there and click Authorize.',
    desktopSubhint: 'If you are already signed in to local OmniMux in this browser, click Check again.',
    openDesktop: 'Open OmniMux Desktop',
    recheck: 'Check again',
  },
} as const

function buildSameOriginStartHopUrl(requestId: string): string {
  const safeId = typeof requestId === 'string' ? requestId : ''
  return `/ext/pair/start?request=${encodeURIComponent(safeId)}&hop=1`
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/"/gu, '&quot;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
}

/**
 * Secret-free same-origin navigation hop for cross-site / same-site top-level arrivals.
 * Re-enters `/ext/pair/start?request=<id>&hop=1` as a same-origin navigation so browsers
 * attach `SameSite=Strict` Host session cookies without relaxing `/ext/pair` checks.
 */
export function pairingStartHopHtml(
  requestId: string,
  options?: { locale?: string },
): string {
  const opts = options && typeof options === 'object' ? options : {}
  const lang: 'zh' | 'en' = String(opts.locale ?? 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'
  const copy = PAIRING_COPY[lang]
  const htmlLang = lang === 'en' ? 'en' : 'zh-CN'
  const target = buildSameOriginStartHopUrl(requestId)
  const targetJson = escapeInlineScriptJson(target)
  const targetAttr = escapeHtmlAttr(target)

  return `<!DOCTYPE html>
<html lang="${htmlLang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${copy.hopTitle}</title>
<style>
 :root{color-scheme:dark light;--bg:var(--dsw-alias-bg-base,Canvas);--fg:var(--dsw-alias-label-primary,CanvasText);--muted:var(--dsw-alias-label-tertiary,GrayText);--border:var(--dsw-alias-border-l2,ButtonBorder)}
 body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
   background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,"PingFang SC",Arial,sans-serif}
 .card{width:min(420px,92vw);text-align:center}
 .title{font-size:16px;font-weight:600;margin:0 0 8px}
 .hint{color:var(--muted);font-size:13px;margin:0 0 18px}
 .link{display:inline-flex;align-items:center;justify-content:center;min-width:120px;padding:10px 20px;border-radius:11px;border:1px solid var(--border);color:var(--fg);text-decoration:none;font-size:14px;font-weight:600}
</style></head><body>
<div class="card">
  <h1 class="title">${copy.hopTitle}</h1>
  <p class="hint">${copy.hopHint}</p>
  <a class="link" href="${targetAttr}">${copy.hopContinue}</a>
</div>
<script>
  const csrfToken = "";
  const nextUrl = ${targetJson};
  window.location.replace(nextUrl);
</script>
</body></html>`
}

/**
 * Secret-free desktop guidance page shown when the browser has no Host session cookie.
 * Never embeds a CSRF token or approval controls.
 */
export function pairingDesktopGuidanceHtml(
  requestId: string,
  code: string = shortCode(requestId),
  options?: PairingPageOptions,
): string {
  const safeId = typeof requestId === 'string' ? requestId : ''
  const safeCode = typeof code === 'string' ? code : shortCode(safeId)
  const opts = options && typeof options === 'object' ? options : {}
  const lang: 'zh' | 'en' = String(opts.locale ?? 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'
  const copy = PAIRING_COPY[lang]
  const status: PairingPageStatus = opts.status
    ?? (opts.expired === true || safeId.trim() === '' ? 'expired' : 'pending')
  const isInactive = status !== 'pending' || safeId.trim() === ''
  const inactiveMessage = status === 'approved'
    ? copy.approvedDone
    : status === 'cancelled'
      ? copy.cancelledDone
      : copy.expired
  const htmlLang = lang === 'en' ? 'en' : 'zh-CN'
  const idJson = escapeInlineScriptJson(safeId)
  const shown = escapeInlineScriptJson(safeCode)
  const recheckUrl = escapeInlineScriptJson(buildSameOriginStartHopUrl(safeId))
  const deepLinkUrl = isSafeDesktopDeepLink(opts.deepLinkUrl) ? opts.deepLinkUrl : undefined
  const hintText = deepLinkUrl !== undefined ? copy.desktopHintActivated : copy.desktopHint

  return `<!DOCTYPE html>
<html lang="${htmlLang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${copy.title}</title>
<style>
 :root{color-scheme:dark light;--bg:var(--dsw-alias-bg-base,Canvas);--fg:var(--dsw-alias-label-primary,CanvasText);--muted:var(--dsw-alias-label-tertiary,GrayText);--border:var(--dsw-alias-border-l2,ButtonBorder);--err:var(--dsw-alias-state-error-primary,coral)}
 @media (prefers-color-scheme:light){
   :root{--err:var(--dsw-alias-state-error-primary,crimson)}
 }
 body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
   background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,"PingFang SC",Arial,sans-serif}
 .card{width:min(420px,92vw);text-align:center}
 .title{font-size:18px;font-weight:600;margin:0 0 12px}
 .label{color:var(--muted);font-size:12.5px;margin-bottom:8px}
 .code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:0.22em;text-indent:0.22em;margin:0 0 10px}
 .hint{color:var(--muted);font-size:13px;margin:0 0 6px;text-wrap:balance}
 .subhint{color:var(--muted);font-size:12px;margin:0 0 22px}
 .row{display:flex;justify-content:center;flex-wrap:wrap;gap:10px}
 .btn-primary,.btn-secondary{display:inline-flex;align-items:center;justify-content:center;min-width:140px;font:inherit;font-weight:600;font-size:14px;border-radius:11px;padding:11px 20px;cursor:pointer;text-decoration:none}
 .btn-primary{background:var(--dsw-alias-button-contrast-fill,CanvasText);color:var(--dsw-alias-label-primary-inverted,Canvas);border:1px solid transparent}
 .btn-secondary{color:var(--fg);background:transparent;border:1px solid var(--border)}
 .btn-primary:hover,.btn-secondary:hover{transform:translateY(-1px)}
 #done{margin-top:20px;color:var(--muted);font-size:13px}
 #done.is-expired{color:var(--err)}
</style></head><body>
<div class="card">
${isInactive
  ? `  <div id="done" class="${status === 'approved' || status === 'cancelled' ? '' : 'is-expired'}" role="status">${inactiveMessage}</div>
<script>
  const requestId = ${idJson};
  const csrfToken = "";
</script>`
  : `  <h1 class="title">${copy.desktopTitle}</h1>
  <div class="label">${copy.desktopCodeLabel}</div>
  <div class="code" id="code"></div>
  <p class="hint">${hintText}</p>
  <p class="subhint">${copy.desktopSubhint}</p>
  <div class="row">
${deepLinkUrl !== undefined ? `    <a id="open-desktop" class="btn-primary" href="${escapeHtmlAttr(deepLinkUrl)}">${copy.openDesktop}</a>\n` : ''}    <button id="recheck" class="btn-secondary" type="button">${copy.recheck}</button>
  </div>
<script>
  const requestId = ${idJson};
  const csrfToken = "";
  const recheckUrl = ${recheckUrl};
  document.getElementById('code').textContent = ${shown};
  document.getElementById('recheck').addEventListener('click', function () {
    window.location.replace(recheckUrl);
  });
</script>`}
</div>
</body></html>`
}

export function pairingPageHtml(
  requestId: string,
  code: string = shortCode(requestId),
  csrfToken: string = '',
  options?: PairingPageOptions,
): string {
  const safeId = typeof requestId === 'string' ? requestId : ''
  const safeCode = typeof code === 'string' ? code : shortCode(safeId)
  const opts = options && typeof options === 'object' ? options : {}
  const lang: 'zh' | 'en' = String(opts.locale ?? 'zh').toLowerCase().startsWith('en') ? 'en' : 'zh'
  const copy = PAIRING_COPY[lang]
  const status: PairingPageStatus = opts.status
    ?? (opts.expired === true || safeId.trim() === '' ? 'expired' : 'pending')
  const isInactive = status !== 'pending' || safeId.trim() === ''
  const inactiveMessage = status === 'approved'
    ? copy.approvedDone
    : status === 'cancelled'
      ? copy.cancelledDone
      : copy.expired
  const id = escapeInlineScriptJson(safeId)
  const shown = escapeInlineScriptJson(safeCode)
  const csrf = escapeInlineScriptJson(isInactive ? '' : csrfToken)
  const copyJson = escapeInlineScriptJson(JSON.stringify(copy))
  const htmlLang = lang === 'en' ? 'en' : 'zh-CN'

  return `<!DOCTYPE html>
<html lang="${htmlLang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${copy.title}</title>
<style>
 :root{color-scheme:dark light;--bg:var(--dsw-alias-bg-base,Canvas);--fg:var(--dsw-alias-label-primary,CanvasText);--muted:var(--dsw-alias-label-tertiary,GrayText);--border:var(--dsw-alias-border-l2,ButtonBorder);--btn-bg:var(--dsw-alias-button-contrast-fill,CanvasText);--btn-fg:var(--dsw-alias-label-primary-inverted,Canvas);--err:var(--dsw-alias-state-error-primary,coral)}
 @media (prefers-color-scheme:light){
   :root{--err:var(--dsw-alias-state-error-primary,crimson)}
 }
 body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
   background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,"PingFang SC",Arial,sans-serif}
 .card{width:min(420px,92vw);text-align:center}
 .label{color:var(--muted);font-size:12.5px;margin-bottom:8px}
 .code{font-size:30px;font-weight:700;letter-spacing:0.22em;margin:0 0 6px}
 .hint{color:var(--muted);font-size:12.5px;margin:0 0 22px}
 .row{display:flex;gap:10px}
 button{flex:1;font:inherit;font-weight:600;font-size:15px;border-radius:11px;padding:13px 0;cursor:pointer}
 #approve{color:var(--btn-fg);background:var(--btn-bg);border:0}
 #cancel{color:var(--fg);background:transparent;border:1px solid var(--border)}
 button:hover{transform:translateY(-1px)}
 button:disabled{opacity:.4;cursor:default;transform:none}
 #error{margin-top:16px;color:var(--err);font-size:13px}
 #done{margin-top:20px;color:var(--muted);font-size:13px}
 #done.is-expired{color:var(--err)}
</style></head><body>
<div class="card">
${isInactive
  ? `  <div id="done" class="${status === 'approved' || status === 'cancelled' ? '' : 'is-expired'}" role="status">${inactiveMessage}</div>
<script>
  const requestId = ${id};
  const csrfToken = "";
</script>`
  : `  <div id="action">
    <div class="label">${copy.label}</div>
    <div class="code" id="code"></div>
    <p class="hint">${copy.hint}</p>
    <div class="row">
      <button id="approve" type="button">${copy.approve}</button>
      <button id="cancel" type="button">${copy.cancel}</button>
    </div>
    <div id="error" role="alert" hidden></div>
  </div>
  <div id="done" role="status" hidden></div>
<script>
  const requestId = ${id};
  const csrfToken = ${csrf};
  const copy = JSON.parse(${copyJson});
  document.getElementById('code').textContent = ${shown};
  const approveBtn = document.getElementById('approve');
  const cancelBtn = document.getElementById('cancel');
  const actionBox = document.getElementById('action');
  const errorBox = document.getElementById('error');
  const doneBox = document.getElementById('done');
  function setBusy(busy) {
    approveBtn.disabled = busy;
    cancelBtn.disabled = busy;
  }
  function showDone(text, isExpired) {
    actionBox.hidden = true;
    doneBox.hidden = false;
    if (isExpired) doneBox.classList.add('is-expired');
    doneBox.textContent = text;
  }
  async function send(action, done) {
    setBusy(true);
    errorBox.hidden = true;
    errorBox.textContent = '';
    try {
      const res = await fetch('/ext/pair/' + action, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: requestId, csrfToken: csrfToken })
      });
      if (!res.ok) {
        if (res.status === 404) {
          let data = null;
          try {
            data = await res.json();
          } catch (parseErr) {
            console.warn(parseErr);
          }
          if (data && data.status === 'approved') {
            showDone(copy.approvedDone, false);
            return;
          }
          if (data && data.status === 'cancelled') {
            showDone(copy.cancelledDone, false);
            return;
          }
          showDone(copy.expired, true);
          return;
        }
        setBusy(false);
        errorBox.hidden = false;
        errorBox.textContent = (res.status === 401 || res.status === 403) ? copy.unauthorized : copy.failed;
        return;
      }
      showDone(done, false);
      setTimeout(function () { window.close() }, 400);
    } catch (error) {
      setBusy(false);
      errorBox.hidden = false;
      errorBox.textContent = copy.failed;
    }
  }
  approveBtn.addEventListener('click', function () {
    void send('approve', copy.approvedDone);
  });
  cancelBtn.addEventListener('click', function () {
    void send('cancel', copy.cancelledDone);
  });
</script>`}
</div>
</body></html>`
}
