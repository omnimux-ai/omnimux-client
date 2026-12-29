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
  | { ok: false; message: string; launchDesktopUrl?: string }

const PAIRING_SESSION_KEY = 'omnimux_pairing_attempt'

interface StoredPairingAttempt {
  requestId: string
  port: number
  tabId: number | null
  originTabId: number | null
  deadline: number
}

function getSessionStorage(): chrome.storage.SessionStorageArea | null {
  if (typeof chrome === 'undefined') return null
  return chrome.storage?.session ?? null
}

async function readStoredAttempt(): Promise<StoredPairingAttempt | null> {
  const storage = getSessionStorage()
  if (!storage) return null
  try {
    const raw = (await storage.get(PAIRING_SESSION_KEY))?.[PAIRING_SESSION_KEY]
    if (!raw || typeof raw !== 'object') return null
    const rec = raw as Record<string, unknown>
    if (typeof rec.requestId !== 'string' || !rec.requestId) return null
    if (typeof rec.port !== 'number' || !Number.isFinite(rec.port)) return null
    if (typeof rec.deadline !== 'number' || !Number.isFinite(rec.deadline)) return null
    return {
      requestId: rec.requestId,
      port: rec.port,
      tabId: typeof rec.tabId === 'number' ? rec.tabId : null,
      originTabId: typeof rec.originTabId === 'number' ? rec.originTabId : null,
      deadline: rec.deadline,
    }
  } catch (err) {
    console.warn('[omnimux-browser] failed to read pairing session state:', err)
    return null
  }
}

async function writeStoredAttempt(attempt: StoredPairingAttempt | null): Promise<void> {
  const storage = getSessionStorage()
  if (!storage) return
  try {
    if (attempt === null) {
      await storage.remove(PAIRING_SESSION_KEY)
    } else {
      await storage.set({ [PAIRING_SESSION_KEY]: attempt })
    }
  } catch (err) {
    console.warn('[omnimux-browser] failed to persist pairing session state:', err)
  }
}

/** Own the in-flight one-click browser pairing request, approval detour tab, and polling timer. */
export function createPairingController({
  currentHostPort,
  persistSettings,
  resetEvictedBridge,
  startBridge,
  removeTab,
  broadcastStatus,
}: PairingControllerDeps) {
  let pairingAttempt: (StoredPairingAttempt & { timer: ReturnType<typeof setInterval> }) | null = null
  let pollInFlight = false
  let attemptGen = 0

  /** Stop waiting for an approval that is no longer live. */
  function stopPairing(): void {
    attemptGen += 1
    pollInFlight = false
    if (pairingAttempt !== null) clearInterval(pairingAttempt.timer)
    pairingAttempt = null
    void writeStoredAttempt(null)
  }

  function attachPollTimer(meta: StoredPairingAttempt): void {
    const attempt: StoredPairingAttempt & { timer: ReturnType<typeof setInterval> } = {
      ...meta,
      timer: setInterval(() => {
        void (async () => {
          const active = pairingAttempt
          if (active === null || active !== attempt || pollInFlight) return
          const gen = attemptGen
          if (Date.now() > active.deadline) {
            stopPairing()
            broadcastStatus(undefined, { state: 'expired' })
            return
          }
          pollInFlight = true
          try {
            const status = await loopbackFetch(
              `http://127.0.0.1:${active.port}/ext/pair/status?request=${encodeURIComponent(active.requestId)}`,
            )
            const body = await status.json() as { state?: unknown; token?: unknown }
            if (pairingAttempt !== attempt || attemptGen !== gen) return
            if (body.state === 'cancelled') {
              stopPairing()
              broadcastStatus(undefined, { state: 'cancelled' })
              return
            }
            if (body.state !== 'approved') {
              if (body.state === 'unknown' || body.state === 'expired') {
                stopPairing()
                broadcastStatus(undefined, { state: 'expired' })
              }
              return
            }
            const { port, tabId, originTabId } = active
            const token = typeof body.token === 'string' ? body.token.trim() : ''
            stopPairing()
            const approvedGen = attemptGen
            if (token === '') {
              return
            }
            const approvedBridgeUrl = `ws://127.0.0.1:${port}/ext/bridge`
            await persistSettings({ bridgeUrl: approvedBridgeUrl, token }).catch((err) => {
              console.warn('[omnimux-browser] persistSettings failed after pairing approval:', err)
            })
            if (attemptGen !== approvedGen) return
            resetEvictedBridge()
            await startBridge()
            if (attemptGen !== approvedGen) return
            broadcastStatus({ bridgeUrl: approvedBridgeUrl, token })
            if (originTabId !== null) {
              await chrome.tabs.update(originTabId, { active: true }).catch((err) => {
                console.warn('[omnimux-browser] failed to restore origin tab after pairing:', err)
              })
            }
            if (tabId !== null) {
              await removeTab(tabId).catch((err) => {
                console.warn('[omnimux-browser] failed to close pairing approval tab:', err)
              })
            }
          } catch {
            // Keep waiting: the host may still be starting up.
          } finally {
            if (attemptGen === gen) pollInFlight = false
          }
        })()
      }, 1_000),
    }
    pairingAttempt = attempt
  }

  /** Resume an unexpired pairing attempt persisted before a service-worker restart. */
  async function resumePairing(): Promise<void> {
    const genAtStart = attemptGen
    const stored = await readStoredAttempt()
    if (attemptGen !== genAtStart || pairingAttempt !== null || stored === null) return
    if (Date.now() > stored.deadline) {
      await writeStoredAttempt(null)
      return
    }
    attachPollTimer(stored)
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
    const startGen = attemptGen

    let requestId = ''
    let approveUrl = ''
    let code = ''
    try {
      const response = await loopbackFetch(`http://127.0.0.1:${port}/ext/pair/request`, { method: 'POST' })
      if (!response.ok) {
        if (response.status === 403) {
          const text = await response.text().catch(() => '')
          if (text.includes('Browser access is disabled')) {
            return {
              ok: false,
              message: zh
                ? '本机 OmniMux 未开启「浏览器访问」，请先在桌面端「设置 > 远程访问」开启后再重试'
                : 'Browser access is disabled in OmniMux Desktop. Enable it in Settings > Web access and retry.',
            }
          }
        }
        throw new Error(String(response.status))
      }
      const body = await response.json() as { requestId?: unknown; approveUrl?: unknown; code?: unknown }
      requestId = typeof body.requestId === 'string' ? body.requestId : ''
      approveUrl = typeof body.approveUrl === 'string' ? body.approveUrl : ''
      code = typeof body.code === 'string' ? body.code : ''
    } catch {
      const launchDesktopUrl = port >= 45120 && port <= 45129 ? 'omnimux-dev://open' : 'omnimux://open'
      return {
        ok: false,
        launchDesktopUrl,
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

    if (attemptGen !== startGen) {
      return { ok: false, message: zh ? '配对已取消' : 'Pairing cancelled' }
    }
    const meta: StoredPairingAttempt = {
      requestId,
      port,
      tabId,
      originTabId,
      deadline: Date.now() + 120_000,
    }
    await writeStoredAttempt(meta)
    if (attemptGen !== startGen) {
      return { ok: false, message: zh ? '配对已取消' : 'Pairing cancelled' }
    }
    attachPollTimer(meta)
    return { ok: true, approveUrl, code }
  }

  void resumePairing()

  return { startPairing, stopPairing, resumePairing }
}
