import type { HoveredMedia } from '../content/media-hover/types.ts'
import { TIKTOK_RUNTIME_MESSAGE } from '../content/tiktok-scene/messages.ts'
import { DISCOVERY_PORTS } from '../shared/discovery-ports.ts'
import { loopbackFetch, readStoredBridgeToken } from '../shared/loopback-fetch.ts'
import type { Settings } from './bridge-discovery.ts'
import {
  discoverHostBase,
  httpBaseFromBridgeUrl,
  requestInspirationSave,
  requestMediaExport,
  type ExportKind,
  type ExportOutcome,
} from './media-export.ts'

/** Validate an incoming TikTok shortcut payload before running host exports. */
export function readTiktokShortcut(message: unknown): { url: string; kind: ExportKind } | null {
  const payload = (message as { payload?: unknown }).payload
  if (typeof payload !== 'object' || payload === null) return null
  const url = (payload as { url?: unknown }).url
  if (typeof url !== 'string' || url.trim() === '') return null
  const kind = (payload as { kind?: unknown }).kind
  if (kind !== undefined && kind !== 'video' && kind !== 'audio') return null
  return { url, kind: kind === 'audio' ? 'audio' : 'video' }
}

/** Parse and validate an image/video payload from hovered media messages. */
export function readHoveredMedia(message: unknown): HoveredMedia | null {
  const payload = (message as { payload?: unknown }).payload
  if (typeof payload !== 'object' || payload === null) return null
  const media = payload as Partial<HoveredMedia>
  if (typeof media.id !== 'string' || typeof media.src !== 'string') return null
  if (media.type !== 'image' && media.type !== 'video') return null
  return media as HoveredMedia
}

export interface HostSaveClientDeps {
  getSettings: () => Pick<Settings, 'bridgeUrl' | 'token'>
  getDiscoveredBridgeUrl: () => string
  getDiscoveredHostBase: () => string
  setDiscoveredHostBase: (base: string) => void
}

function isHttpMediaUrl(raw: unknown): raw is string {
  return typeof raw === 'string' && /^https?:\/\//i.test(raw.trim())
}

/** Own local-host discovery, save-target classification/imports, hover-media staging, and image-save tracking. */
export function createHostSaveClient({
  getSettings,
  getDiscoveredBridgeUrl,
  getDiscoveredHostBase,
  setDiscoveredHostBase,
}: HostSaveClientDeps) {
  const pendingImageAssetSaves = new Map<string, (response: unknown) => void>()
  const pendingMediaByWindow = new Map<number, HoveredMedia>()
  let latestPendingMedia: HoveredMedia | null = null

  async function hostHttpBase(options?: { forceProbe?: boolean }): Promise<string | null> {
    if (!options?.forceProbe) {
      const settings = getSettings()
      const known = settings.bridgeUrl !== '' ? settings.bridgeUrl : getDiscoveredBridgeUrl()
      if (known !== '') {
        const base = httpBaseFromBridgeUrl(known)
        if (base !== null) return base
      }
      const existing = getDiscoveredHostBase()
      if (existing !== '') return existing
    }
    const candidatePorts = await resolveHostCandidatePorts()
    const found = await discoverHostBase(candidatePorts)
    if (found !== null) setDiscoveredHostBase(found)
    return found
  }

  function resetDiscoveredHostBase(): void {
    setDiscoveredHostBase('')
  }

  async function runTiktokShortcut(
    type: string,
    request: { url: string; kind: ExportKind },
  ): Promise<ExportOutcome> {
    const base = await hostHttpBase()
    if (base === null) return { ok: false, code: 'unreachable' }
    const bridgeToken = getSettings().token.trim() || (await readStoredBridgeToken())
    try {
      if (type === TIKTOK_RUNTIME_MESSAGE.saveToInspiration) {
        return await requestInspirationSave({ base, url: request.url, bridgeToken, fetchImpl: loopbackFetch })
      }
      return await requestMediaExport({ base, url: request.url, kind: request.kind, bridgeToken, fetchImpl: loopbackFetch })
    } catch {
      return { ok: false, code: 'unreachable' }
    }
  }

  async function resolveHostCandidatePorts(targetPort?: number): Promise<number[]> {
    const candidatePorts: number[] = []
    if (typeof targetPort === 'number' && !isNaN(targetPort)) candidatePorts.push(targetPort)
    try {
      const saved = (await chrome.storage.local.get('omnimux_target_port'))?.omnimux_target_port
      const port = saved ? parseInt(String(saved), 10) : undefined
      if (port && !isNaN(port) && !candidatePorts.includes(port)) candidatePorts.push(port)
    } catch {
      // Storage unavailable: fall back to default ports.
    }
    for (const port of DISCOVERY_PORTS) {
      if (!candidatePorts.includes(port)) candidatePorts.push(port)
    }
    return candidatePorts
  }

  async function saveMediaToHostInspiration(payload: HoveredMedia): Promise<boolean> {
    const safeCoverUrl = isHttpMediaUrl(payload.previewSrc)
      ? payload.previewSrc.trim()
      : (isHttpMediaUrl(payload.src) ? payload.src.trim() : '')
    const safeMediaUrls = isHttpMediaUrl(payload.src) ? [payload.src.trim()] : []
    if (safeCoverUrl === '' && safeMediaUrls.length === 0) {
      return false
    }

    const candidatePorts = [...DISCOVERY_PORTS]
    try {
      const saved = (await chrome.storage.local.get('omnimux_target_port'))?.omnimux_target_port
      const p = saved ? parseInt(String(saved), 10) : undefined
      if (p && !isNaN(p) && !candidatePorts.includes(p)) {
        candidatePorts.unshift(p)
      }
    } catch {
      // Ignore storage failure.
    }

    const title = (payload.alt || payload.pageTitle || '网页灵感素材').trim().slice(0, 120)
    const itemBody = {
      title: title || '未命名素材',
      type: payload.type === 'video' ? 'video' : 'image',
      source_platform: payload.pageUrl.includes('x.com') || payload.pageUrl.includes('twitter.com')
        ? 'twitter'
        : (payload.pageUrl.includes('tiktok.com') ? 'tiktok' : 'web'),
      source_url: payload.pageUrl,
      cover_url: safeCoverUrl,
      media_urls: safeMediaUrls,
      content: (payload.alt || payload.pageTitle || '').trim().slice(0, 2000),
      auto_analyze: false,
      tags: ['网页采集', payload.type === 'video' ? '视频' : '图片'],
    }

    for (const port of candidatePorts) {
      try {
        const res = await loopbackFetch(`http://127.0.0.1:${port}/omnimux/inspiration/local`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(itemBody),
          signal: AbortSignal.timeout(2000),
        })
        if (res.ok || res.status === 201 || res.status === 200) {
          return true
        }
      } catch {
        // Try next candidate port.
      }
    }
    return false
  }

  function stashPendingMedia(windowId: number | undefined, payload: HoveredMedia): void {
    latestPendingMedia = payload
    if (typeof windowId === 'number') {
      pendingMediaByWindow.set(windowId, payload)
    }
  }

  function takePendingMedia(windowId?: number, mediaId?: string): HoveredMedia | null {
    if (typeof windowId === 'number' && pendingMediaByWindow.has(windowId)) {
      const pending = pendingMediaByWindow.get(windowId)!
      if (mediaId === undefined || pending.id === mediaId) {
        pendingMediaByWindow.delete(windowId)
        if (latestPendingMedia?.id === pending.id) latestPendingMedia = null
        return pending
      }
    }
    if (latestPendingMedia !== null && (mediaId === undefined || latestPendingMedia.id === mediaId)) {
      const pending = latestPendingMedia
      latestPendingMedia = null
      return pending
    }
    return null
  }

  function registerImageAssetSave(requestId: string, sendResponse: (response: unknown) => void): void {
    pendingImageAssetSaves.set(requestId, sendResponse)
  }

  function settleImageAssetSave(requestId: string, response: unknown): void {
    const respond = pendingImageAssetSaves.get(requestId)
    if (respond === undefined) return
    pendingImageAssetSaves.delete(requestId)
    respond(response)
  }

  function failPendingImageAssetSaves(): void {
    for (const respond of pendingImageAssetSaves.values()) {
      respond({ ok: false, error: { code: 'save-unconfirmed' } })
    }
    pendingImageAssetSaves.clear()
  }

  return {
    hostHttpBase,
    resetDiscoveredHostBase,
    runTiktokShortcut,
    resolveHostCandidatePorts,
    saveMediaToHostInspiration,
    stashPendingMedia,
    takePendingMedia,
    registerImageAssetSave,
    settleImageAssetSave,
    failPendingImageAssetSaves,
  }
}
