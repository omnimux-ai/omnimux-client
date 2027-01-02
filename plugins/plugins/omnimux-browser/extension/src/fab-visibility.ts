/**
 * Visibility rules, persistence, and shortcut constants for the floating
 * companion ball (FAB).
 *
 * The default scope reuses `platformForHost` + `surfaces/registry.ts` as the
 * single source of truth so only deeply adapted platforms (X and TikTok) show
 * the floating ball unless the user opts into all sites.
 *
 * Because content scripts share the host page's `localStorage`, only the panel
 * writes the synchronous mirror (`mirror: true`). Content scripts persist
 * per-site hide decisions strictly to `chrome.storage.local` (`mirror: false`).
 *
 * @module
 */

import { safeGetStorage, safeSetStorage } from './i18n.ts'
import { FEATURE_FLAG, FEATURE_FLAG_MESSAGE, parseFlagValue } from './feature-flags.ts'
import { platformForHost } from './platform/registry.ts'
import { surfaceAllowed } from './content/surfaces/registry.ts'
import {
  isExtensionContextInvalidated,
  isExtensionContextInvalidatedError,
  safeAddChromeListener,
} from './shared/extension-context.ts'

/** Three-state visibility mode for the page floating ball. */
export type FabVisibilityMode = 'supported' | 'all' | 'off'

export const FAB_VISIBILITY_MODES: readonly FabVisibilityMode[] = ['supported', 'all', 'off']

/** Default mode: show only on deeply supported platforms (X and TikTok). */
export const FAB_VISIBILITY_DEFAULT: FabVisibilityMode = 'supported'

/** `chrome.storage.local` key for the three-state visibility mode. */
export const FAB_VISIBILITY_MODE_KEY = 'omnimux_fab_visibility_mode'

/** `chrome.storage.local` key for normalized hostnames where the ball is hidden. */
export const FAB_HIDDEN_HOSTS_KEY = 'omnimux_fab_hidden_hosts'

/** Runtime message action carrying mode and/or hidden-host updates to a tab. */
export const FAB_VISIBILITY_MESSAGE = 'OMNIMUX_FAB_VISIBILITY'

/** Upper bound on persisted per-site hidden hostnames. */
export const MAX_FAB_HIDDEN_HOSTS = 200

/** Suggested default keyboard shortcut declared in the extension manifests. */
export const DEFAULT_PANEL_SHORTCUT = 'Alt+Shift+O'

/** Built-in browser command names that toggle the native side panel. */
export const PANEL_SHORTCUT_COMMANDS: readonly string[] = ['_execute_action', '_execute_sidebar_action']

export interface FabVisibilityUpdate {
  mode?: FabVisibilityMode
  hiddenHosts?: string[]
}

export interface FabVisibilityDecisionInput {
  mode: FabVisibilityMode
  hostname: string
  hiddenHosts: readonly string[]
  hiddenThisPage: boolean
  isFullscreen: boolean
}

export function isFabVisibilityMode(value: unknown): value is FabVisibilityMode {
  return value === 'supported' || value === 'all' || value === 'off'
}

/**
 * Normalizes a hostname for per-site hide matching: lowercases, strips one
 * leading `www.`, and trims trailing dots. Rejects strings containing
 * whitespace, slashes, or scheme characters.
 */
export function normalizeFabSiteHost(hostname: string): string {
  if (typeof hostname !== 'string') return ''
  let host = hostname.trim().toLowerCase()
  if (host === '' || /[\s/:?#@]/.test(host)) return ''
  while (host.endsWith('.')) host = host.slice(0, -1)
  if (host.startsWith('www.')) host = host.slice(4)
  return host
}

/**
 * Whether `hostname` is allowed to show the floating ball in `supported` mode.
 * Delegated to the platform table and surface registry so no second host list
 * exists.
 */
export function isFabSupportedHostname(hostname: string): boolean {
  const normalized = normalizeFabSiteHost(hostname)
  if (normalized === '') return false
  const entry = platformForHost(normalized)
  return surfaceAllowed({ platform: entry.id, pageType: 'unknown' }, 'brand-fab')
}

/**
 * Parses a stored mode while preserving a legacy `omnimux_fab_enabled: false`
 * opt-out so users who previously turned off the floating ball never see it
 * reappear after upgrading.
 */
export function parseFabVisibilityMode(raw: unknown, legacyFabEnabled?: unknown): FabVisibilityMode {
  if (isFabVisibilityMode(raw)) return raw
  if (legacyFabEnabled === false || legacyFabEnabled === 'false') return 'off'
  return FAB_VISIBILITY_DEFAULT
}

/**
 * Parses and normalizes a stored list of hidden hostnames. Accepts an array or
 * its JSON-serialized mirror string, deduplicates while preserving order, and
 * enforces `MAX_FAB_HIDDEN_HOSTS`.
 */
export function parseFabHiddenHosts(raw: unknown): string[] {
  let candidate: unknown = raw
  if (typeof raw === 'string') {
    if (raw.trim() === '') return []
    try {
      candidate = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(candidate)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of candidate) {
    if (typeof item !== 'string') continue
    const host = normalizeFabSiteHost(item)
    if (host === '' || seen.has(host)) continue
    seen.add(host)
    result.push(host)
    if (result.length >= MAX_FAB_HIDDEN_HOSTS) break
  }
  return result
}

/**
 * Computes whether the floating ball should be visible on the current page.
 * Precedence: fullscreen -> hidden this page -> mode 'off' -> hidden host ->
 * mode 'all' -> supported host allowlist.
 */
export function shouldShowFab(input: FabVisibilityDecisionInput): boolean {
  if (input.isFullscreen || input.hiddenThisPage || input.mode === 'off') return false
  const host = normalizeFabSiteHost(input.hostname)
  if (host !== '' && input.hiddenHosts.includes(host)) return false
  if (input.mode === 'all') return true
  return isFabSupportedHostname(input.hostname)
}

function chromeStorageLocal(): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined' || chrome === null || isExtensionContextInvalidated()) return null
  try {
    const local = chrome.storage?.local
    return local === undefined || local === null ? null : local
  } catch (error) {
    if (!isExtensionContextInvalidatedError(error)) {
      console.debug('[omnimux-browser] fab visibility storage unavailable:', error)
    }
    return null
  }
}

function chromeRuntime(): typeof chrome.runtime | null {
  if (typeof chrome === 'undefined' || chrome === null || isExtensionContextInvalidated()) return null
  try {
    return chrome.runtime ?? null
  } catch (error) {
    if (!isExtensionContextInvalidatedError(error)) {
      console.debug('[omnimux-browser] fab visibility runtime unavailable:', error)
    }
    return null
  }
}

/** Synchronous first-paint read of the mode mirror (panel origin only writes it). */
export function readFabVisibilityModeSync(): FabVisibilityMode {
  return parseFabVisibilityMode(
    safeGetStorage(FAB_VISIBILITY_MODE_KEY),
    safeGetStorage(FEATURE_FLAG.fab),
  )
}

/** Authoritative async read from `chrome.storage.local`, optionally falling back to the panel mirror. */
export async function readFabVisibilityMode(options: { mirror?: boolean } = {}): Promise<FabVisibilityMode> {
  const allowMirror = options.mirror !== false
  const local = chromeStorageLocal()
  if (local === null) return allowMirror ? readFabVisibilityModeSync() : FAB_VISIBILITY_DEFAULT
  try {
    const [newResult, legacyResult] = await Promise.all([
      local.get(FAB_VISIBILITY_MODE_KEY),
      local.get(FEATURE_FLAG.fab),
    ])
    const newRaw = typeof newResult === 'object' && newResult !== null
      ? (newResult as Record<string, unknown>)[FAB_VISIBILITY_MODE_KEY]
      : undefined
    const legacyRaw = typeof legacyResult === 'object' && legacyResult !== null
      ? (legacyResult as Record<string, unknown>)[FEATURE_FLAG.fab]
      : undefined
    if (newRaw === undefined && legacyRaw === undefined) {
      return allowMirror ? readFabVisibilityModeSync() : FAB_VISIBILITY_DEFAULT
    }
    return parseFabVisibilityMode(newRaw, legacyRaw)
  } catch {
    return allowMirror ? readFabVisibilityModeSync() : FAB_VISIBILITY_DEFAULT
  }
}

/**
 * Persists the visibility mode and mirrors both the new key and the legacy
 * boolean key (`mode !== 'off'`) for backward compatibility.
 */
export async function writeFabVisibilityMode(
  mode: FabVisibilityMode,
  options: { mirror?: boolean } = {},
): Promise<void> {
  const normalized = isFabVisibilityMode(mode) ? mode : FAB_VISIBILITY_DEFAULT
  const legacyEnabled = normalized !== 'off'
  if (options.mirror !== false) {
    safeSetStorage(FAB_VISIBILITY_MODE_KEY, normalized)
    safeSetStorage(FEATURE_FLAG.fab, legacyEnabled ? 'true' : 'false')
  }
  const local = chromeStorageLocal()
  if (local === null) return
  try {
    await local.set({
      [FAB_VISIBILITY_MODE_KEY]: normalized,
      [FEATURE_FLAG.fab]: legacyEnabled,
    })
  } catch {
    // Mirror retains the choice for the current surface when storage fails.
  }
}

/** Synchronous first-paint read of the hidden-hosts mirror. */
export function readFabHiddenHostsSync(): string[] {
  return parseFabHiddenHosts(safeGetStorage(FAB_HIDDEN_HOSTS_KEY))
}

/** Authoritative async read of hidden hostnames from `chrome.storage.local`, optionally falling back to the panel mirror. */
export async function readFabHiddenHosts(options: { mirror?: boolean } = {}): Promise<string[]> {
  const allowMirror = options.mirror !== false
  const local = chromeStorageLocal()
  if (local === null) return allowMirror ? readFabHiddenHostsSync() : []
  try {
    const result = await local.get(FAB_HIDDEN_HOSTS_KEY)
    if (typeof result !== 'object' || result === null) return allowMirror ? readFabHiddenHostsSync() : []
    const raw = (result as Record<string, unknown>)[FAB_HIDDEN_HOSTS_KEY]
    if (raw === undefined) return allowMirror ? readFabHiddenHostsSync() : []
    return parseFabHiddenHosts(raw)
  } catch {
    return allowMirror ? readFabHiddenHostsSync() : []
  }
}

/**
 * Persists the normalized hidden-hosts list. Content scripts MUST pass
 * `{ mirror: false }` so host-page `localStorage` is never touched.
 */
export async function writeFabHiddenHosts(
  hosts: readonly string[],
  options: { mirror?: boolean } = {},
): Promise<string[]> {
  const normalized = parseFabHiddenHosts(hosts)
  if (options.mirror !== false) {
    safeSetStorage(FAB_HIDDEN_HOSTS_KEY, JSON.stringify(normalized))
  }
  const local = chromeStorageLocal()
  if (local === null) return normalized
  try {
    await local.set({ [FAB_HIDDEN_HOSTS_KEY]: normalized })
  } catch {
    // Storage failure does not crash the active tab or panel.
  }
  return normalized
}

/**
 * Adds one normalized hostname to the hidden list and returns the updated list.
 * Aborts without overwriting storage when the existing list cannot be read.
 */
export async function addFabHiddenHost(
  hostname: string,
  options: { mirror?: boolean } = {},
): Promise<string[] | null> {
  const host = normalizeFabSiteHost(hostname)
  const current = options.mirror === false
    ? await readStoredHiddenHostsOnly()
    : await readFabHiddenHosts()
  if (current === null) return null
  if (host === '') return current
  if (current.includes(host)) return current
  return writeFabHiddenHosts([...current, host], options)
}

/** Reads `chrome.storage.local` without consulting page `localStorage`; returns `null` on read failure so callers never wipe existing entries. */
async function readStoredHiddenHostsOnly(): Promise<string[] | null> {
  const local = chromeStorageLocal()
  if (local === null) return null
  try {
    const result = await local.get(FAB_HIDDEN_HOSTS_KEY)
    if (typeof result !== 'object' || result === null) return []
    const raw = (result as Record<string, unknown>)[FAB_HIDDEN_HOSTS_KEY]
    return raw === undefined ? [] : parseFabHiddenHosts(raw)
  } catch (error) {
    console.debug('[omnimux-browser] aborted hidden-host read before write:', error)
    return null
  }
}

/** Removes one normalized hostname from the hidden list and returns the updated list. */
export async function removeFabHiddenHost(hostname: string): Promise<string[]> {
  const host = normalizeFabSiteHost(hostname)
  const current = await readFabHiddenHosts()
  const next = current.filter((item) => item !== host)
  return writeFabHiddenHosts(next)
}

/** Clears every hidden hostname and returns an empty array. */
export async function clearFabHiddenHosts(): Promise<string[]> {
  return writeFabHiddenHosts([])
}

/** Builds the runtime message sent to an active tab after a setting change. */
export function fabVisibilityMessage(update: FabVisibilityUpdate): {
  action: string
  mode?: FabVisibilityMode
  hiddenHosts?: string[]
} {
  const payload: { action: string; mode?: FabVisibilityMode; hiddenHosts?: string[] } = {
    action: FAB_VISIBILITY_MESSAGE,
  }
  if (update.mode !== undefined) payload.mode = update.mode
  if (update.hiddenHosts !== undefined) payload.hiddenHosts = parseFabHiddenHosts(update.hiddenHosts)
  return payload
}

/** Parses an incoming runtime message carrying FAB visibility updates or legacy toggle updates. */
export function fabVisibilityUpdateFromMessage(message: unknown): FabVisibilityUpdate | null {
  if (typeof message !== 'object' || message === null) return null
  const candidate = message as {
    action?: unknown
    key?: unknown
    enabled?: unknown
    mode?: unknown
    hiddenHosts?: unknown
  }
  if (candidate.action === FAB_VISIBILITY_MESSAGE) {
    const update: FabVisibilityUpdate = {}
    if (isFabVisibilityMode(candidate.mode)) update.mode = candidate.mode
    if (candidate.hiddenHosts !== undefined) update.hiddenHosts = parseFabHiddenHosts(candidate.hiddenHosts)
    return update.mode !== undefined || update.hiddenHosts !== undefined ? update : null
  }
  if (candidate.action === FEATURE_FLAG_MESSAGE && candidate.key === FEATURE_FLAG.fab) {
    return { mode: parseFlagValue(candidate.enabled) ? FAB_VISIBILITY_DEFAULT : 'off' }
  }
  return null
}

/**
 * Subscribes to both `chrome.storage.onChanged` (`local` area) and direct
 * runtime messages for FAB visibility mode and hidden hosts.
 */
export function subscribeFabVisibility(listener: (update: FabVisibilityUpdate) => void): () => void {
  const storageHandler = (changes: Record<string, chrome.storage.StorageChange>, areaName: string): void => {
    if (areaName !== 'local') return
    const update: FabVisibilityUpdate = {}
    const modeChange = changes[FAB_VISIBILITY_MODE_KEY]
    const legacyChange = changes[FEATURE_FLAG.fab]
    const hostsChange = changes[FAB_HIDDEN_HOSTS_KEY]

    if (modeChange !== undefined) {
      if (modeChange.newValue === undefined && legacyChange === undefined) {
        // Defer when the explicit mode key is deleted so any remaining legacy
        // opt-out in storage is respected via an authoritative read.
        void readFabVisibilityMode().then((mode) => listener({ mode }))
      } else {
        update.mode = parseFabVisibilityMode(modeChange.newValue, legacyChange?.newValue)
      }
    } else if (legacyChange !== undefined) {
      // Only honor a standalone legacy toggle write when no explicit mode was written alongside it.
      update.mode = parseFlagValue(legacyChange.newValue) ? FAB_VISIBILITY_DEFAULT : 'off'
    }
    if (hostsChange !== undefined) {
      update.hiddenHosts = parseFabHiddenHosts(hostsChange.newValue)
    }
    if (update.mode !== undefined || update.hiddenHosts !== undefined) {
      listener(update)
    }
  }

  const unwatch = safeAddChromeListener(
    () => (typeof chrome !== 'undefined' && chrome !== null ? chrome.storage?.onChanged : undefined),
    storageHandler,
  )

  const messageHandler = (message: unknown): undefined => {
    const update = fabVisibilityUpdateFromMessage(message)
    if (update !== null) listener(update)
    return undefined
  }

  const unlisten = safeAddChromeListener(
    () => chromeRuntime()?.onMessage,
    messageHandler,
  )

  return () => {
    unwatch()
    unlisten()
  }
}

/** Picks the live side-panel shortcut string from `chrome.commands.getAll()`. */
export function resolvePanelShortcutFromCommands(
  commands: readonly { name?: string; shortcut?: string }[] | undefined,
): string {
  if (!Array.isArray(commands)) return ''
  for (const name of PANEL_SHORTCUT_COMMANDS) {
    const found = commands.find((cmd) => cmd?.name === name)
    if (found !== undefined) {
      return typeof found.shortcut === 'string' ? found.shortcut.trim() : ''
    }
  }
  return ''
}
