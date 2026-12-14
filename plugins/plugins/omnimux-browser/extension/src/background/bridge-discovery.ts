import { BRIDGE_CONFIG_PATH } from 'omnimux-browser/src/protocol.ts'
import { DISCOVERY_PORTS } from '../shared/discovery-ports.ts'
import { loopbackFetch } from '../shared/loopback-fetch.ts'
import { normalizeTrustedOrigin } from '../security/trusted-origins.ts'

/** User settings persisted in chrome.storage.local. */
export interface Settings {
  bridgeUrl: string
  token: string
  sharePageContent: 'ask' | 'auto' | 'off'
  /** Allow every browser operation without an approval prompt. */
  unrestrictedBrowserAccess: boolean
  /** Origins whose state-changing actions may run without another prompt. */
  trustedActionOrigins: string[]
  /** Show an OS notification when no side panel can display an approval. */
  approvalNotifications: boolean
  /** Restore the current tab and page path's conversation when the panel reopens. */
  autoResumeSession: boolean
  /** Explicitly opt in to high-privilege Chrome DevTools tools (default OFF). */
  devtoolsEnabled: boolean
  /**
   * Model the one-shot text generation (page Copilot bodies) is pinned to.
   *
   * An empty string is the documented "follow the chat model" choice: the
   * temporary session then inherits the host default exactly as it did before
   * this setting existed. It is never inferred from the chat model here —
   * the two consumption scenarios stay independently configurable (#3629).
   */
  textModel: string
  /** Provider that owns {@link textModel}; empty when the model id is enough. */
  textProvider: string
  /** Reasoning effort for {@link textModel}; empty when it has no reasoning. */
  textEffort: string
}

export const SETTINGS_DEFAULTS: Settings = {
  bridgeUrl: '',
  token: '',
  sharePageContent: 'auto',
  unrestrictedBrowserAccess: false,
  trustedActionOrigins: [],
  approvalNotifications: true,
  autoResumeSession: true,
  devtoolsEnabled: false,
  textModel: '',
  textProvider: '',
  textEffort: '',
}

export const LEGACY_LOCAL_URL = 'ws://127.0.0.1:3080'

/** Probe local candidate ports via `/ext/bridge-config` (with active-port HTTP fallback) until a bridge responds. */
export async function discoverBridge(shouldContinue: () => boolean = () => true): Promise<string | undefined> {
  let prioritizedPorts = [...DISCOVERY_PORTS]
  try {
    const saved = (await chrome.storage.local.get('omnimux_target_port'))?.omnimux_target_port
    const p = saved ? parseInt(saved, 10) : undefined
    if (p && !isNaN(p)) {
      prioritizedPorts = [p, ...DISCOVERY_PORTS.filter((x) => x !== p)]
    }
  } catch {
    // Ignore storage failure
  }

  // Start every probe at once but read the answers in priority order, so a
  // 30-port bounded sweep still costs one timeout instead of 30.
  const probes = prioritizedPorts.map(async (port): Promise<string | undefined> => {
    if (!shouldContinue()) return undefined
    try {
      const response = await loopbackFetch(`http://127.0.0.1:${port}/ext/bridge-config`, {
        signal: AbortSignal.timeout(1_000),
      })
      if (!shouldContinue()) return undefined
      if (response.ok) {
        const body = await response.json().catch(() => ({})) as { wsUrl?: unknown }
        if (typeof body.wsUrl === 'string' && body.wsUrl.startsWith('ws://')) return body.wsUrl
      }
    } catch {
      // Port absent or unbridged: continue scanning remaining candidates.
    }
    return undefined
  })
  for (const probe of probes) {
    const url = await probe
    if (url !== undefined) return url
    if (!shouldContinue()) return undefined
  }

  // Fallback: find the first active DSH / OmniMux instance port.
  const rootProbes = prioritizedPorts.map(async (port): Promise<string | undefined> => {
    if (!shouldContinue()) return undefined
    try {
      const response = await loopbackFetch(`http://127.0.0.1:${port}/`, {
        signal: AbortSignal.timeout(600),
      })
      if (response.status > 0) return `ws://127.0.0.1:${port}/ext/bridge`
    } catch {
      // Port not listening.
    }
    return undefined
  })
  for (const probe of rootProbes) {
    const url = await probe
    if (url !== undefined) return url
    if (!shouldContinue()) return undefined
  }
  return undefined
}

/** Whether a bridge WebSocket URL points at a local loopback instance. */
export function isLocalBridgeAddress(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.hostname === '127.0.0.1'
      || parsed.hostname === 'localhost'
      || parsed.hostname === '::1'
      || parsed.hostname === '[::1]'
  } catch {
    return false
  }
}

/** Normalize loopback aliases (`localhost`, `[::1]`) to the extension CSP's `127.0.0.1`. */
export function canonicalLoopbackUrl(raw: string): string {
  if (!isLocalBridgeAddress(raw)) return raw
  try {
    const parsed = new URL(raw)
    parsed.hostname = '127.0.0.1'
    return parsed.toString()
  } catch {
    return raw
  }
}

/** Avoid opening a noisy loopback WebSocket until the local bridge responds cleanly on `/ext/bridge-config`. */
export async function probeBridge(url: string): Promise<boolean> {
  try {
    if (!isLocalBridgeAddress(url)) return true
    const target = new URL(canonicalLoopbackUrl(url))
    target.protocol = target.protocol === 'wss:' ? 'https:' : 'http:'
    target.pathname = BRIDGE_CONFIG_PATH
    target.search = ''
    target.hash = ''
    const response = await loopbackFetch(target, { signal: AbortSignal.timeout(1_200) }).catch(() => null)
    if (response === null || !response.ok) return false
    const body = await response.json().catch(() => null) as { wsUrl?: unknown } | null
    return typeof body?.wsUrl === 'string' && /^wss?:\/\//i.test(body.wsUrl)
  } catch {
    return false
  }
}

/** Sanitize persisted settings fields while preserving user text-model preferences. */
export function normalizeSettings(candidate: Settings): Settings {
  const trusted = Array.isArray(candidate.trustedActionOrigins)
    ? [...new Set(candidate.trustedActionOrigins.map(normalizeTrustedOrigin).filter((entry): entry is string => entry !== undefined))].sort()
    : []
  const sharePageContent = candidate.sharePageContent === 'auto' || candidate.sharePageContent === 'off'
    ? candidate.sharePageContent
    : candidate.sharePageContent === 'ask' ? 'ask' : 'auto'
  const textString = (value: unknown): string => (typeof value === 'string' ? value : '')
  return {
    ...candidate,
    sharePageContent,
    unrestrictedBrowserAccess: candidate.unrestrictedBrowserAccess === true,
    trustedActionOrigins: trusted,
    approvalNotifications: candidate.approvalNotifications !== false,
    autoResumeSession: candidate.autoResumeSession !== false,
    devtoolsEnabled: candidate.devtoolsEnabled === true,
    textModel: textString(candidate.textModel),
    textProvider: textString(candidate.textProvider),
    textEffort: textString(candidate.textEffort),
  }
}
