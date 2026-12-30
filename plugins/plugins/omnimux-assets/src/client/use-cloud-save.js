/**
 * The save-to-local controller for the cloud source tab.
 *
 * State and AbortControllers live in a module-scoped store rather than inside
 * the React hook instance so unmounting the Assets tab under default
 * `keepMounted: false` never cancels an in-flight cloud save; explicit
 * `cancel(asset)` remains the only abort path.
 *
 * The save is single-flight *per asset id* — a repeat click on the same row
 * while its copy is in progress is dropped rather than racing that row into the
 * library, while a second card's save starts its own request instead of being
 * swallowed. Every failure surfaces only the sealed generic `error.saveFailed`
 * message without leaking host internals into the DOM.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { CLOUD_SOURCE_PREFIX, cloudSaveKey, isCloudAssetSaved, createCloudSaveFlight, extractSavedCloudIds } from './cloud-save-flight.js'
import { saveCloudAssetToLocal } from './cloud-save.js'
import { resolveCategoryLabel } from './local-categories.js'

/** How long the "saved" notice stays on screen. */
export const CLOUD_NOTICE_MS = 4500

const cloudSaveStore = {
  flight: createCloudSaveFlight(),
  /** @type {Map<string, AbortController>} */
  controllers: new Map(),
  /** @type {Record<string, any>} */
  progressByKey: {},
  /** @type {{ id: number, kind: 'success' | 'error', text: string, asset: any | null } | null} */
  toast: null,
  toastPaused: false,
  toastSeq: 0,
  /** @type {ReturnType<typeof setTimeout> | null} */
  toastTimer: null,
  /** @type {Set<() => void>} */
  listeners: new Set(),
  /** @type {Set<(asset: any) => void>} */
  savedCallbacks: new Set(),
}

function clearToastTimer() {
  if (cloudSaveStore.toastTimer !== null) {
    clearTimeout(cloudSaveStore.toastTimer)
    cloudSaveStore.toastTimer = null
  }
}

function emitStore() {
  for (const listener of cloudSaveStore.listeners) {
    listener()
  }
}

function scheduleToastDismiss() {
  clearToastTimer()
  if (!cloudSaveStore.toast || cloudSaveStore.toastPaused) return
  cloudSaveStore.toastTimer = setTimeout(() => {
    cloudSaveStore.toastTimer = null
    cloudSaveStore.toast = null
    cloudSaveStore.toastPaused = false
    emitStore()
  }, CLOUD_NOTICE_MS)
}

function setToast(next) {
  cloudSaveStore.toast = next
  if (!next) cloudSaveStore.toastPaused = false
  scheduleToastDismiss()
  emitStore()
}

function setProgressByKey(updater) {
  const prev = cloudSaveStore.progressByKey
  const next = typeof updater === 'function' ? updater(prev) : updater
  if (next === prev) return
  cloudSaveStore.progressByKey = next
  emitStore()
}

function nextToastId() {
  cloudSaveStore.toastSeq += 1
  return cloudSaveStore.toastSeq
}

function readStoreSnapshot() {
  return {
    savedIds: new Set(cloudSaveStore.flight.savedIds),
    savingIds: new Set(cloudSaveStore.flight.savingIds),
    progressByKey: cloudSaveStore.progressByKey,
    toast: cloudSaveStore.toast,
  }
}

/**
 * Test-only reset for module-level cloud save state.
 */
export function resetCloudSaveStoreForTests() {
  for (const controller of cloudSaveStore.controllers.values()) {
    controller.abort()
  }
  cloudSaveStore.controllers.clear()
  clearToastTimer()
  cloudSaveStore.flight = createCloudSaveFlight()
  cloudSaveStore.progressByKey = {}
  cloudSaveStore.toast = null
  cloudSaveStore.toastPaused = false
  cloudSaveStore.toastSeq = 0
  cloudSaveStore.listeners.clear()
  cloudSaveStore.savedCallbacks.clear()
}

/**
 * @param {(key: string) => string} t
 * @param {string} assetName
 * @param {any} savedAsset
 */
function formatSavedNoticeText(t, assetName, savedAsset, categories = null) {
  const displayName = String(savedAsset?.name || assetName || '')
  const categoryType = typeof savedAsset?.type === 'string' ? savedAsset.type.trim() : ''
  const resolved = categoryType !== '' ? resolveCategoryLabel(categoryType, categories, t) : ''
  const categoryLabel = resolved && resolved !== categoryType ? resolved : ''
  if (categoryLabel !== '') {
    return t('cloud.save.notice')
      .replace('{name}', () => displayName)
      .replace('{category}', () => categoryLabel)
  }
  const fallbackTpl = t('cloud.save.noticeFallback')
  if (fallbackTpl && fallbackTpl !== 'cloud.save.noticeFallback') {
    return fallbackTpl.replace('{name}', () => displayName)
  }
  return t('cloud.save.notice').replace('{name}', () => displayName).replace('{category}', () => '')
}

/**
 * @param {{
 *   t: (key: string) => string,
 *   categories?: any[],
 *   localAssets?: any[],
 *   localAssetsReady?: boolean,
 *   onAssetSaved?: (asset: any) => void,
 * }} options
 */
export function useCloudSave(options) {
  const { t, categories, localAssets, localAssetsReady = false, onAssetSaved } = options
  const [snapshot, setSnapshot] = useState(readStoreSnapshot)
  const onAssetSavedRef = useRef(onAssetSaved)
  const categoriesRef = useRef(categories)
  onAssetSavedRef.current = onAssetSaved
  categoriesRef.current = categories

  useEffect(() => {
    const sync = () => {
      setSnapshot(readStoreSnapshot())
    }
    const callback = (asset) => {
      onAssetSavedRef.current?.(asset)
    }
    cloudSaveStore.listeners.add(sync)
    cloudSaveStore.savedCallbacks.add(callback)
    sync()
    return () => {
      cloudSaveStore.listeners.delete(sync)
      cloudSaveStore.savedCallbacks.delete(callback)
    }
  }, [])

  useEffect(() => {
    if (!localAssetsReady || !Array.isArray(localAssets)) return
    const persisted = extractSavedCloudIds(localAssets)
    if (cloudSaveStore.flight.syncSaved(persisted)) {
      emitStore()
    }
  }, [localAssetsReady, localAssets])

  const dismissToast = useCallback(() => {
    cloudSaveStore.toastPaused = false
    setToast(null)
  }, [])

  const pauseToast = useCallback(() => {
    cloudSaveStore.toastPaused = true
    clearToastTimer()
  }, [])

  const resumeToast = useCallback(() => {
    cloudSaveStore.toastPaused = false
    scheduleToastDismiss()
  }, [])

  const cancel = useCallback((asset) => {
    const key = cloudSaveKey(asset, asset?.variant)
    const controller = cloudSaveStore.controllers.get(key)
    if (controller) controller.abort()
  }, [])

  /**
   * Save one row, reporting whether it landed and why it did not.
   * @param {any} asset
   * @returns {Promise<boolean>}
   */
  const save = useCallback(async (asset) => {
    const flight = cloudSaveStore.flight
    const id = cloudSaveKey(asset, asset?.variant)
    // A row with no id, a row already in flight and a row already saved are all
    // dropped here: the first has nothing to save, and the other two are visible
    // on the card itself (saving / saved), so the click is explained, not lost.
    if (isCloudAssetSaved(flight.savedIds, asset, asset?.variant) || flight.admit(id) !== 'accept') return false
    const controller = new AbortController()
    cloudSaveStore.controllers.set(id, controller)
    cloudSaveStore.toastPaused = false
    setProgressByKey((prev) => ({ ...prev, [id]: { loaded: 0, total: 0, percent: null } }))
    setToast(null)
    let ok = false
    try {
      const result = await saveCloudAssetToLocal(asset, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (controller.signal.aborted) return
          setProgressByKey((prev) => ({ ...prev, [id]: progress }))
        },
      })
      if (result.aborted || controller.signal.aborted) {
        return false
      }
      if (!result.ok) {
        // 宿主 message 是诊断信息，只进控制台：通知条上只允许那一句失败文案。
        console.error('[assets] cloud save failed', result.error)
        setToast({ id: nextToastId(), kind: 'error', text: t('error.saveFailed'), asset: null })
        return false
      }
      ok = true
      const savedAsset = result.asset
        ? { ...result.asset, source: result.asset.source || `${CLOUD_SOURCE_PREFIX}${id}` }
        : null
      if (savedAsset) {
        for (const cb of cloudSaveStore.savedCallbacks) {
          cb(savedAsset)
        }
      }
      setToast({
        id: nextToastId(),
        kind: 'success',
        text: formatSavedNoticeText(t, String(asset?.name ?? ''), savedAsset, categoriesRef.current),
        asset: savedAsset,
      })
      return true
    } catch (caught) {
      if (caught?.name === 'AbortError' || controller.signal.aborted) {
        return false
      }
      console.error(caught)
      setToast({ id: nextToastId(), kind: 'error', text: t('error.saveFailed'), asset: null })
      return false
    } finally {
      if (cloudSaveStore.controllers.get(id) === controller) {
        cloudSaveStore.controllers.delete(id)
      }
      setProgressByKey((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
      flight.settle(id, ok)
      emitStore()
    }
  }, [t])

  const { savedIds, savingIds, progressByKey, toast } = snapshot
  const notice = toast?.text ?? ''
  return { savedIds, savingIds, progressByKey, notice, toast, dismissToast, pauseToast, resumeToast, save, cancel }
}
