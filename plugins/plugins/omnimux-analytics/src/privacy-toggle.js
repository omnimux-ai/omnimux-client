/**
 * Async, non-blocking privacy gate synced with desktop-preferences-extra.json.
 *
 * Precedence:
 * 1. `envDisabled` (`OMNIMUX_ANALYTICS_DISABLED=1|true`) hard-locks cloud reporting off.
 * 2. Desktop preference `usageAnalytics: false` disables cloud reporting immediately.
 * 3. Missing or unreadable preference file keeps the configured default (`true`).
 */

import { watch } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

/**
 * @param {{
 *   prefFile?: string,
 *   envDisabled?: boolean,
 *   onDisabled?: () => void,
 *   log?: { warn?: (...args: unknown[]) => void },
 * }} options
 */
export function createPrivacyToggle(options = {}) {
  const prefFile = typeof options.prefFile === 'string' ? options.prefFile.trim() : ''
  const envDisabled = Boolean(options.envDisabled)
  const onDisabled = typeof options.onDisabled === 'function' ? options.onDisabled : () => {}
  const log = options.log ?? console

  let prefEnabled = true
  let loaded = envDisabled || !prefFile
  let disposed = false
  /** @type {import('node:fs').FSWatcher | null} */
  let watcher = null
  /** @type {Promise<void> | null} */
  let inFlight = null

  const isCloudEnabled = () => !envDisabled && loaded && prefEnabled
  const isReady = () => loaded

  function applyValue(nextEnabled) {
    const wasEnabled = isCloudEnabled()
    prefEnabled = nextEnabled
    loaded = true
    if (wasEnabled && !isCloudEnabled()) {
      onDisabled()
    }
  }

  function attachWatcher() {
    if (watcher || disposed || envDisabled || !prefFile) return
    try {
      const targetName = basename(prefFile)
      const targetDir = dirname(prefFile)
      watcher = watch(targetDir, (_eventType, filename) => {
        if (disposed) return
        if (!filename || String(filename) === targetName) {
          void refresh()
        }
      })
      watcher.on?.('error', (error) => {
        log.warn?.(`[omnimux-analytics] privacy toggle watch error: ${error instanceof Error ? error.message : String(error)}`)
      })
      watcher.unref?.()
    } catch (error) {
      // Directory may not exist in fresh profiles or minimal unit tests; refresh() retries lazily.
      if (error?.code !== 'ENOENT') {
        log.warn?.(`[omnimux-analytics] privacy toggle watch unavailable: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  async function readPreference() {
    if (disposed || envDisabled || !prefFile) return
    try {
      const text = await readFile(prefFile, 'utf8')
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.usageAnalytics === 'boolean') {
          applyValue(parsed.usageAnalytics)
          return
        }
      }
      applyValue(true)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        applyValue(true)
        return
      }
      loaded = true
      log.warn?.(`[omnimux-analytics] failed to read privacy toggle: ${error instanceof Error ? error.message : String(error)}`)
      // Fail safe to default-on only on transient absence; corrupt JSON keeps previous state unless missing.
    } finally {
      attachWatcher()
    }
  }

  function refresh() {
    if (disposed || envDisabled || !prefFile) return Promise.resolve()
    if (!inFlight) {
      inFlight = readPreference().finally(() => {
        inFlight = null
      })
    }
    return inFlight
  }

  const ready = (!envDisabled && prefFile)
    ? refresh().then(() => isCloudEnabled())
    : Promise.resolve(isCloudEnabled())

  attachWatcher()

  function dispose() {
    disposed = true
    if (watcher) {
      try {
        watcher.close()
      } catch (error) {
        log.warn?.(`[omnimux-analytics] privacy toggle close error: ${error instanceof Error ? error.message : String(error)}`)
      }
      watcher = null
    }
  }

  return {
    isCloudEnabled,
    isReady,
    ready,
    refresh,
    dispose,
  }
}
