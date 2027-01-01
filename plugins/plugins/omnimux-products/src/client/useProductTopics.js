import { useCallback, useEffect, useRef, useState } from 'react'
import { getProductTopics, writeProductTopics } from './api.js'

function errorKey(result) {
  if (result.body?.error === 'keyword-conflict') return 'topics.keywordConflict'
  if (result.body?.error === 'topic-save-failed') return 'topics.saveFailed'
  if (result.body?.error === 'topic-product-busy') return 'topics.productBusy'
  if (result.body?.error === 'topic-model-failed') return 'topics.modelFailed'
  if (result.body?.error === 'topic-search-failed') return 'topics.searchFailed'
  if (result.body?.error === 'topic-unavailable') return 'topics.serviceUnavailable'
  if (result.status === 400) return 'topics.invalidRequest'
  if (result.status === 404) return 'topics.productMissing'
  if (result.status === 502 || result.status === 503) return 'topics.serviceUnavailable'
  if (result.status === 409) return 'topics.conflict'
  return 'topics.writeFailed'
}

export function useProductTopics(productId) {
  const [snapshot, setSnapshot] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [operation, setOperation] = useState('')
  const loadRef = useRef(null)
  const writeRef = useRef(null)

  const refresh = useCallback(async ({ saved = false } = {}) => {
    loadRef.current?.abort()
    const controller = new AbortController()
    loadRef.current = controller
    const isCurrent = () => loadRef.current === controller && !controller.signal.aborted
    setLoading(true)
    setLoadError('')
    try {
      const result = await getProductTopics(productId, controller.signal)
      if (!isCurrent()) return
      const data = result.body
      if (!result.ok || data?.ok !== true || !Array.isArray(data.keywords) || !Array.isArray(data.topics)) {
        setLoadError(saved ? 'topics.savedRefreshFailed' : 'topics.loadFailed')
        return
      }
      setSnapshot(data)
    } catch (error) {
      if (error?.name !== 'AbortError' && isCurrent()) {
        setLoadError(saved ? 'topics.savedRefreshFailed' : 'topics.loadFailed')
      }
    } finally {
      if (loadRef.current === controller) {
        loadRef.current = null
        setLoading(false)
      }
    }
  }, [productId])

  useEffect(() => {
    void refresh()
    return () => {
      loadRef.current?.abort()
      loadRef.current = null
      writeRef.current?.abort()
      writeRef.current = null
    }
  }, [refresh])

  async function submit(body) {
    if (writeRef.current) return null
    const controller = new AbortController()
    writeRef.current = controller
    const isCurrent = () => writeRef.current === controller && !controller.signal.aborted
    setOperation(body.action)
    try {
      const result = await writeProductTopics(productId, body, controller.signal)
      if (!isCurrent()) return null
      if (!result.ok || result.body?.ok !== true) {
        const preview = result.body?.error === 'topic-save-failed' && Array.isArray(result.body.preview)
          ? result.body.preview
          : null
        const error = errorKey(result)
        const explain = ['topics.modelFailed', 'topics.searchFailed', 'topics.serviceUnavailable', 'topics.saveFailed'].includes(error)
        const detail = explain && typeof result.body?.message === 'string' ? result.body.message : ''
        return { error, preview, detail }
      }
      if (body.action !== 'research') await refresh({ saved: true })
      return isCurrent() ? result.body : null
    } catch (error) {
      return isCurrent() && error?.name !== 'AbortError' ? { error: 'topics.writeFailed' } : null
    } finally {
      if (writeRef.current === controller) {
        writeRef.current = null
        setOperation('')
      }
    }
  }

  return {
    snapshot, loading, loadError, operation, refresh, submit,
    cancelOperation: () => writeRef.current?.abort(),
  }
}
