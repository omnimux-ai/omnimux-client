/**
 * The save-to-local controller for the cloud source tab.
 *
 * One controller per stage rather than one per view: the cloud cards and the
 * preview modal share it, so a row saved from either entry point is marked in
 * both. `savedIds` syncs with the local library's `cloud:<id>` records so the
 * collected state persists across reloads and clears when removed locally.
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

/** How long the "saved" notice stays on screen. */
export const CLOUD_NOTICE_MS = 4500

/**
 * @param {(key: string) => string} t
 * @param {string} assetName
 * @param {any} savedAsset
 */
function formatSavedNoticeText(t, assetName, savedAsset) {
  const displayName = String(savedAsset?.name || assetName || '')
  const categoryType = typeof savedAsset?.type === 'string' ? savedAsset.type.trim() : ''
  const categoryKey = categoryType !== '' ? `type.${categoryType}` : ''
  const rawCategory = categoryKey !== '' ? t(categoryKey) : ''
  const categoryLabel = rawCategory && rawCategory !== categoryKey ? rawCategory : ''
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
 *   localAssets?: any[],
 *   localAssetsReady?: boolean,
 *   onAssetSaved?: (asset: any) => void,
 * }} options
 */
export function useCloudSave(options) {
  const { t, localAssets, localAssetsReady = false, onAssetSaved } = options
  const [savedIds, setSavedIds] = useState(() => new Set())
  const [savingIds, setSavingIds] = useState(() => new Set())
  const [progressByKey, setProgressByKey] = useState(() => ({}))
  const [toast, setToast] = useState(/** @type {{ id: number, kind: 'success' | 'error', text: string, asset: any | null } | null} */ (null))
  const [toastPaused, setToastPaused] = useState(false)
  const toastSeqRef = useRef(0)
  const controllersRef = useRef(/** @type {Map<string, AbortController>} */ (new Map()))
  const flightRef = useRef(/** @type {ReturnType<typeof createCloudSaveFlight> | null} */ (null))
  if (flightRef.current === null) flightRef.current = createCloudSaveFlight()

  useEffect(() => () => {
    for (const controller of controllersRef.current.values()) {
      controller.abort()
    }
    controllersRef.current.clear()
  }, [])

  useEffect(() => {
    if (!localAssetsReady || !Array.isArray(localAssets)) return
    const flight = flightRef.current
    if (!flight) return
    const persisted = extractSavedCloudIds(localAssets)
    if (flight.syncSaved(persisted)) {
      setSavedIds(new Set(flight.savedIds))
    }
  }, [localAssetsReady, localAssets])

  const dismissToast = useCallback(() => {
    setToast(null)
    setToastPaused(false)
  }, [])

  const pauseToast = useCallback(() => {
    setToastPaused(true)
  }, [])

  const resumeToast = useCallback(() => {
    setToastPaused(false)
  }, [])

  const cancel = useCallback((asset) => {
    const key = cloudSaveKey(asset, asset?.variant)
    const controller = controllersRef.current.get(key)
    if (controller) controller.abort()
  }, [])

  /**
   * Save one row, reporting whether it landed and why it did not.
   * @param {any} asset
   * @returns {Promise<boolean>}
   */
  const save = useCallback(async (asset) => {
    const flight = flightRef.current
    const id = cloudSaveKey(asset, asset?.variant)
    // A row with no id, a row already in flight and a row already saved are all
    // dropped here: the first has nothing to save, and the other two are visible
    // on the card itself (saving / saved), so the click is explained, not lost.
    if (isCloudAssetSaved(flight.savedIds, asset, asset?.variant) || flight.admit(id) !== 'accept') return false
    const controller = new AbortController()
    controllersRef.current.set(id, controller)
    setSavingIds(new Set(flight.savingIds))
    setProgressByKey((prev) => ({ ...prev, [id]: { loaded: 0, total: 0, percent: null } }))
    setToast(null)
    setToastPaused(false)
    let ok = false
    const nextToastId = () => {
      toastSeqRef.current += 1
      return toastSeqRef.current
    }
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
      if (savedAsset) onAssetSaved?.(savedAsset)
      setToast({
        id: nextToastId(),
        kind: 'success',
        text: formatSavedNoticeText(t, String(asset?.name ?? ''), savedAsset),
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
      if (controllersRef.current.get(id) === controller) {
        controllersRef.current.delete(id)
      }
      setProgressByKey((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
      flight.settle(id, ok)
      setSavedIds(new Set(flight.savedIds))
      setSavingIds(new Set(flight.savingIds))
    }
  }, [onAssetSaved, t])

  useEffect(() => {
    if (!toast || toastPaused) return undefined
    const timer = setTimeout(() => {
      setToast(null)
      setToastPaused(false)
    }, CLOUD_NOTICE_MS)
    return () => { clearTimeout(timer) }
  }, [toast, toastPaused])

  const notice = toast?.text ?? ''
  return { savedIds, savingIds, progressByKey, notice, toast, dismissToast, pauseToast, resumeToast, save, cancel }
}
