import { getUiLocale } from '../i18n.ts'
import { loopbackFetch } from '../shared/loopback-fetch.ts'
import type { Settings } from './bridge-discovery.ts'

export interface PairingControllerDeps {
  currentHostPort: () => number
  persistSettings: (next: Partial<Settings>) => Promise<void>
  resetEvictedBridge: () => void
  startBridge: () => Promise<void>
  removeTab: (tabId: number) => Promise<void>
  broadcastStatus: (
    boundSettings?: { bridgeUrl: string; token: string },
    pairingOutcome?: { state: 'cancelled' | 'expired' },
  ) => void
}

export type PairingStartResult =
  | { ok: true; approveUrl: string; code: string }
  | { ok: false; message: string }

/** Own the in-flight one-click browser pairing request, approval detour tab, and polling timer. */
export function createPairingController({
  currentHostPort,
  persistSettings,
  resetEvictedBridge,
  startBridge,
  removeTab,
  broadcastStatus,
}: PairingControllerDeps) {
  let pairingAttempt: { requestId: string; tabId: number | null; timer: ReturnType<typeof setInterval> } | null = null

  /** Stop waiting for an approval that is no longer live. */
  function stopPairing(): void {
    if (pairingAttempt !== null) clearInterval(pairingAttempt.timer)
    pairingAttempt = null
  }

  /**
   * Open the host's approval page and pick the token up once it is approved.
   *
   * @returns the opened approval URL, or the user-facing reason it failed.
   */
  async function startPairing(): Promise<PairingStartResult> {
    const zh = getUiLocale() === 'zh'
    const port = currentHostPort()
    stopPairing()

    let requestId = ''
    let approveUrl = ''
    let code = ''
    try {
      const response = await loopbackFetch(`http://127.0.0.1:${port}/ext/pair/request`, { method: 'POST' })
      if (!response.ok) throw new Error(String(response.status))
      const body = await response.json() as { requestId?: unknown; approveUrl?: unknown; code?: unknown }
      requestId = typeof body.requestId === 'string' ? body.requestId : ''
      approveUrl = typeof body.approveUrl === 'string' ? body.approveUrl : ''
      code = typeof body.code === 'string' ? body.code : ''
    } catch {
      return {
        ok: false,
        message: zh
          ? `连不上本机实例（端口 ${port}），请确认应用正在运行`
          : `Cannot reach the local instance on port ${port} — is the app running?`,
      }
    }
    if (requestId === '' || approveUrl === '') {
      return { ok: false, message: zh ? '本机没有返回授权地址' : 'The host returned no approval page' }
    }

    let originTabId: number | null = null
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
      originTabId = typeof active?.id === 'number' ? active.id : null
    } catch {
      originTabId = null
    }

    let tabId: number | null = null
    try {
      const tab = await chrome.tabs.create({ url: approveUrl })
      tabId = typeof tab?.id === 'number' ? tab.id : null
    } catch {
      return { ok: false, message: zh ? '无法打开授权页' : 'The approval page could not be opened' }
    }

    const deadline = Date.now() + 120_000
    pairingAttempt = {
      requestId,
      tabId,
      timer: setInterval(() => {
        void (async () => {
          const attempt = pairingAttempt
          if (attempt === null) return
          if (Date.now() > deadline) {
            broadcastStatus(undefined, { state: 'expired' })
            stopPairing()
            return
          }
          try {
            const status = await loopbackFetch(
              `http://127.0.0.1:${port}/ext/pair/status?request=${encodeURIComponent(attempt.requestId)}`,
            )
            const body = await status.json() as { state?: unknown; token?: unknown }
            if (body.state === 'cancelled') {
              broadcastStatus(undefined, { state: 'cancelled' })
              stopPairing()
              return
            }
            if (body.state !== 'approved') {
              if (body.state === 'unknown' || body.state === 'expired') {
                broadcastStatus(undefined, { state: 'expired' })
                stopPairing()
              }
              return
            }
            const token = typeof body.token === 'string' ? body.token.trim() : ''
            if (token === '') {
              stopPairing()
              return
            }
            const approvedBridgeUrl = `ws://127.0.0.1:${port}/ext/bridge`
            await persistSettings({ bridgeUrl: approvedBridgeUrl, token }).catch(() => {})
            resetEvictedBridge()
            await startBridge()
            broadcastStatus({ bridgeUrl: approvedBridgeUrl, token })
            if (originTabId !== null) await chrome.tabs.update(originTabId, { active: true }).catch(() => {})
            if (attempt.tabId !== null) await removeTab(attempt.tabId).catch(() => {})
            stopPairing()
          } catch {
            // Keep waiting: the host may still be starting up.
          }
        })()
      }, 1_000),
    }
    return { ok: true, approveUrl, code }
  }

  return { startPairing, stopPairing }
}
