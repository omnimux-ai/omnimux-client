import { memo, useEffect, useRef, useState } from 'react'
import { EditIcon } from './icons.tsx'

export const DomFillButton = memo(function DomFillButton({
  textToFill,
  locale = 'zh',
  activeTabId
}: {
  textToFill: string
  locale?: 'zh' | 'en'
  activeTabId?: number | null
}) {
  const isEn = locale === 'en'
  const [status, setStatus] = useState<'idle' | 'filling' | 'success' | 'fallback'>('idle')
  const [feedbackMsg, setFeedbackMsg] = useState('')
  const mountedRef = useRef(true)
  const fillingRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  const scheduleReset = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      if (mountedRef.current) setStatus('idle')
    }, 2500)
  }

  const handleFill = async () => {
    if (!textToFill.trim() || fillingRef.current || status === 'filling') return
    fillingRef.current = true
    setStatus('filling')

    const cleanText = textToFill
      .replace(/^#+\s+/gm, '') // Remove markdown headers
      .replace(/\*\*(.*?)\*\*/g, '$1') // Unbold
      .trim()

    try {
      // 1. Float iframe mode: route through the extension background worker (verified via isOwnFloatingPanel)
      // so draft text never crosses main-world window.parent.postMessage and cannot be spoofed by webpage JS.
      if (window.parent && window.parent !== window) {
        try {
          const res = await chrome.runtime.sendMessage({
            type: 'FILL_FLOAT_HOST_DOM',
            payload: { text: cleanText },
          }) as { success?: boolean; message?: string } | undefined
          if (!mountedRef.current) return
          if (res?.success) {
            setStatus('success')
            setFeedbackMsg(res.message || (isEn ? 'Filled' : '已填写'))
          } else {
            setStatus('fallback')
            setFeedbackMsg(res?.message || (isEn ? 'Copied' : '已复制到剪贴板'))
            await navigator.clipboard.writeText(cleanText).catch(() => {})
          }
        } catch {
          if (!mountedRef.current) return
          setStatus('fallback')
          setFeedbackMsg(isEn ? 'Copied' : '已复制到剪贴板')
          await navigator.clipboard.writeText(cleanText).catch(() => {})
        }
        if (mountedRef.current) scheduleReset()
        return
      }

      // 2. Native Side Panel mode: send message to active tab
      if (activeTabId) {
        try {
          const res = await chrome.tabs.sendMessage(activeTabId, {
            action: 'FILL_HOST_DOM',
            payload: { text: cleanText }
          })
          if (!mountedRef.current) return
          if (res?.success) {
            setStatus('success')
            setFeedbackMsg(res.message || (isEn ? 'Filled' : '已填写'))
          } else {
            setStatus('fallback')
            setFeedbackMsg(res?.message || (isEn ? 'Copied' : '已复制'))
          }
        } catch {
          if (!mountedRef.current) return
          setStatus('fallback')
          setFeedbackMsg(isEn ? 'Copied' : '已复制到剪贴板')
          await navigator.clipboard.writeText(cleanText).catch(() => {})
        }
        if (mountedRef.current) scheduleReset()
        return
      }

      // 3. Fallback to clipboard
      try {
        await navigator.clipboard.writeText(cleanText)
        if (!mountedRef.current) return
        setStatus('fallback')
        setFeedbackMsg(isEn ? 'Copied' : '已复制到剪贴板')
      } catch {
        if (!mountedRef.current) return
        setStatus('fallback')
        setFeedbackMsg(isEn ? 'Failed' : '复制失败')
      }
      if (mountedRef.current) scheduleReset()
    } finally {
      fillingRef.current = false
    }
  }

  const getLabel = () => {
    if (status === 'filling') return isEn ? 'Filling…' : '填写中…'
    if (status === 'success') return feedbackMsg || (isEn ? 'Filled' : '已填写')
    if (status === 'fallback') return feedbackMsg || (isEn ? 'Copied' : '已复制')
    return isEn ? 'Fill page' : '填入页面'
  }

  return (
    <button
      type="button"
      className={`dom-fill-btn ${status}`}
      data-label={getLabel()}
      disabled={status === 'filling'}
      onClick={handleFill}
      title={isEn ? 'Insert into page composer (X, TikTok, generic)' : '填入当前网页输入框（支持 X / TikTok / 通用网页）'}
      aria-label={getLabel()}
    >
      <EditIcon size={12} />
    </button>
  )
})
