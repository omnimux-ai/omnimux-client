import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import { injectInfluencerStyles } from './styles.js'

const MODAL_OCCLUSION_SELECTOR = [
  '[role="dialog"]',
  '[aria-modal="true"]',
  '[data-slot="dialog-content"]',
  '.dsh-modal',
  '[data-omnimux-modal]',
].join(', ')

function normalizeBounds(rect) {
  if (!rect) return null
  const x = Math.max(0, Math.round(rect.left))
  const y = Math.max(0, Math.round(rect.top))
  const width = Math.max(0, Math.round(rect.width))
  const height = Math.max(0, Math.round(rect.height))
  return { x, y, width, height }
}

function hasVisibleModalOverlay() {
  if (typeof document === 'undefined') return false
  const candidates = document.querySelectorAll(MODAL_OCCLUSION_SELECTOR)
  for (const el of candidates) {
    if (!(el instanceof HTMLElement)) continue
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') continue
    const style = window.getComputedStyle?.(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
      continue
    }
    const r = el.getBoundingClientRect?.()
    if (r && r.width > 0 && r.height > 0) return true
  }
  return false
}

const NON_LOCAL_URI_RE = /^(?:blob:|data:|https?:)/i

function deliverActionToChat(action) {
  if (!action || action.type !== 'send-to-chat' || typeof window === 'undefined') return
  const localPath = typeof action.localPath === 'string' ? action.localPath.trim() : ''
  if (!localPath || NON_LOCAL_URI_RE.test(localPath)) {
    console.warn('omnimux-influencer: rejected non-local chat handoff path')
    return
  }
  const rawPreviewUrl = typeof action.previewUrl === 'string' ? action.previewUrl.trim() : ''
  if (/^blob:/i.test(rawPreviewUrl)) {
    console.warn('omnimux-influencer: rejected ephemeral blob previewUrl in chat handoff')
    return
  }
  const title = action.title || action.fileName || 'Character Studio'
  const extMatch = /\.([A-Za-z0-9]+)$/.exec(action.fileName || '')
  const defaultExt = action.kind === 'video' ? 'MP4' : 'PNG'
  const extension = (extMatch ? extMatch[1] : defaultExt).toUpperCase()
  const attachmentPayload = {
    source: 'influencer',
    sourcePlugin: 'omnimux-influencer',
    kind: action.kind,
    title,
    fileName: action.fileName,
    name: action.fileName,
    mimeType: action.mimeType,
    extension,
    localPath,
    path: localPath,
    relativePath: localPath,
    absolutePath: localPath,
    previewUrl: rawPreviewUrl,
    entityId: action.taskId || action.fileName,
    metadata: {
      task_id: action.taskId,
      kind: action.kind,
      file_name: action.fileName,
      local_path: localPath,
    },
  }

  const refApi = window.__omnimuxReference
  if (refApi && typeof refApi.deliver === 'function') {
    try {
      refApi.deliver({
        id: String(action.taskId || action.fileName),
        source: 'influencer',
        title,
        kind: action.kind,
        file: {
          relativePath: localPath,
          absolutePath: localPath,
          previewUrl: rawPreviewUrl,
          extension,
        },
        context: {
          scene: 'influencer',
          summary: title,
          metadata: attachmentPayload.metadata,
        },
      })
      return
    } catch (err) {
      console.warn('omnimux-influencer: reference delivery failed, falling back', err?.message)
    }
  }

  const wb = window.__omnimuxWorkbench
  if (wb) {
    if (typeof wb.setConversationCollapsed === 'function') {
      try {
        wb.setConversationCollapsed(false)
      } catch (err) {
        console.warn('omnimux-influencer: expand conversation failed', err?.message)
      }
    }
    if (typeof wb.setFocus === 'function') {
      try {
        wb.setFocus('split')
      } catch (err) {
        console.warn('omnimux-influencer: setFocus failed', err?.message)
      }
    }
  }

  const store = window.__omnimuxAttachments
  if (store && typeof store.addAttachment === 'function') {
    try {
      const activeSessionId = store.getActiveSessionId?.() || ''
      store.addAttachment(activeSessionId, attachmentPayload)
    } catch (err) {
      console.warn('omnimux-influencer: addAttachment failed', err?.message)
    }
  } else if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('omnimux:add-to-conversation', { detail: attachmentPayload }))
  }
}

export function InfluencerStage({ t, visible = true }) {
  injectInfluencerStyles()

  const translate = useCallback(
    (key, fallback) => {
      if (typeof t === 'function') {
        const res = t(key)
        if (res && res !== key) return res
      }
      return fallback
    },
    [t],
  )

  const viewportRef = useRef(null)
  const openedRef = useRef(false)
  const mountedRef = useRef(true)
  const openSeqRef = useRef(0)
  const openingRef = useRef(false)
  const visibleRef = useRef(Boolean(visible))
  visibleRef.current = Boolean(visible)
  const translateRef = useRef(translate)
  translateRef.current = translate
  const [everOpened, setEverOpened] = useState(Boolean(visible))
  const [status, setStatus] = useState('loading')
  const [errorMessage, setErrorMessage] = useState('')
  const [config, setConfig] = useState({
    siteBaseUrl: 'https://omnimux.ai',
    embedUrl: 'https://omnimux.ai/influencer?embed=desktop',
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openSeqRef.current += 1
      openingRef.current = false
    }
  }, [])

  useEffect(() => {
    if (visible) setEverOpened(true)
  }, [visible])

  const omnimuxWeb = typeof window !== 'undefined' ? window.dshDesktop?.omnimuxWeb : undefined
  const isElectronEmbed = Boolean(omnimuxWeb && typeof omnimuxWeb.open === 'function')

  const syncBoundsAndVisibility = useCallback(() => {
    if (!isElectronEmbed) return
    const el = viewportRef.current
    if (!visibleRef.current || !el || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
      if (openedRef.current) void omnimuxWeb.setVisible?.(false)
      return
    }
    const rect = normalizeBounds(el.getBoundingClientRect?.())
    const occluded = hasVisibleModalOverlay()
    if (!rect || rect.width < 20 || rect.height < 20 || occluded) {
      if (openedRef.current) void omnimuxWeb.setVisible?.(false)
      return
    }
    void omnimuxWeb.setBounds?.(rect)
    if (openedRef.current) {
      void omnimuxWeb.setVisible?.(true)
    }
  }, [isElectronEmbed, omnimuxWeb])

  const syncBoundsRef = useRef(syncBoundsAndVisibility)
  syncBoundsRef.current = syncBoundsAndVisibility

  const openEmbedded = useCallback(async (forceReload = false) => {
    if (!forceReload && (openingRef.current || openedRef.current)) return
    const seq = ++openSeqRef.current
    openingRef.current = true
    setStatus('loading')
    setErrorMessage('')
    let nextConfig = {
      siteBaseUrl: 'https://omnimux.ai',
      embedUrl: 'https://omnimux.ai/influencer?embed=desktop',
    }
    try {
      try {
        const res = await fetch('/omnimux/influencer/config', { cache: 'no-store' })
        if (!mountedRef.current || seq !== openSeqRef.current) return
        if (res.ok) {
          const json = await res.json()
          if (!mountedRef.current || seq !== openSeqRef.current) return
          if (json?.siteBaseUrl) {
            nextConfig = {
              siteBaseUrl: json.siteBaseUrl,
              embedUrl: json.embedUrl || `${json.siteBaseUrl}/influencer?embed=desktop`,
            }
            setConfig(nextConfig)
          }
        }
      } catch (err) {
        console.warn('omnimux-influencer: config fetch failed', err?.message)
      }

      if (!mountedRef.current || seq !== openSeqRef.current) return
      if (!isElectronEmbed) {
        setStatus('browser-fallback')
        return
      }

      const rawRect = normalizeBounds(viewportRef.current?.getBoundingClientRect?.())
      const rect = rawRect && rawRect.width >= 20 && rawRect.height >= 20
        ? rawRect
        : {
            x: 0,
            y: 0,
            width: 960,
            height: 700,
          }
      const result = forceReload && openedRef.current
        ? (visibleRef.current && rawRect && rawRect.width >= 20 && rawRect.height >= 20
            ? await omnimuxWeb.reload(rawRect)
            : await omnimuxWeb.reload())
        : await omnimuxWeb.open(rect, {
            siteBaseUrl: nextConfig.siteBaseUrl,
            visible: visibleRef.current && !hasVisibleModalOverlay(),
          })
      if (!mountedRef.current || seq !== openSeqRef.current) return
      if (result && result.ok === false) {
        setStatus('error')
        setErrorMessage(result.error || translateRef.current('embedError', '无法加载角色工作台'))
        return
      }
      openedRef.current = true
      setStatus('ready')
      syncBoundsRef.current()
    } catch (err) {
      if (!mountedRef.current || seq !== openSeqRef.current) return
      setStatus('error')
      setErrorMessage(err instanceof Error ? err.message : translateRef.current('embedError', '无法加载角色工作台'))
    } finally {
      if (seq === openSeqRef.current) {
        openingRef.current = false
      }
    }
  }, [isElectronEmbed, omnimuxWeb])

  useEffect(() => {
    if (!everOpened) return undefined
    void openEmbedded(false)
    return () => {
      if (isElectronEmbed && openedRef.current) {
        void omnimuxWeb.setVisible?.(false)
      }
    }
  }, [everOpened, openEmbedded, isElectronEmbed, omnimuxWeb])

  useEffect(() => {
    if (!everOpened) return
    syncBoundsAndVisibility()
  }, [everOpened, visible, syncBoundsAndVisibility])

  useEffect(() => {
    if (!isElectronEmbed || !everOpened) return undefined

    let rafId = 0
    const scheduleSync = () => {
      if (rafId) return
      rafId = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(() => {
            rafId = 0
            syncBoundsAndVisibility()
          })
        : setTimeout(() => {
            rafId = 0
            syncBoundsAndVisibility()
          }, 0)
    }

    const el = viewportRef.current
    const ro = typeof ResizeObserver === 'function' && el
      ? new ResizeObserver(scheduleSync)
      : null
    if (ro && el) ro.observe(el)

    const io = typeof IntersectionObserver === 'function' && el
      ? new IntersectionObserver(scheduleSync)
      : null
    if (io && el) io.observe(el)

    const mo = typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body
      ? new MutationObserver(scheduleSync)
      : null
    if (mo && document.body) {
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open', 'aria-modal', 'aria-hidden', 'hidden', 'style', 'class'],
      })
    }

    window.addEventListener('resize', scheduleSync)
    document.addEventListener('visibilitychange', scheduleSync)

    return () => {
      if (rafId) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
        else clearTimeout(rafId)
      }
      ro?.disconnect()
      io?.disconnect()
      mo?.disconnect()
      window.removeEventListener('resize', scheduleSync)
      document.removeEventListener('visibilitychange', scheduleSync)
    }
  }, [isElectronEmbed, everOpened, syncBoundsAndVisibility])

  useEffect(() => {
    if (!isElectronEmbed || typeof window === 'undefined') return undefined

    const stopAction = typeof omnimuxWeb.onAction === 'function'
      ? omnimuxWeb.onAction((action) => deliverActionToChat(action))
      : undefined

    const hubEvents = window.__omnimuxHubEvents
    const unsubCreate = hubEvents?.subscribe?.('omnimux:influencer:task-created', (ev) => {
      void omnimuxWeb.notifyTaskEvent?.({
        type: 'task-created',
        ...(ev?.payload?.taskId ? { taskId: String(ev.payload.taskId) } : {}),
        ...(ev?.payload?.kind ? { action: String(ev.payload.kind) } : {}),
      })
    })
    const unsubUpdate = hubEvents?.subscribe?.('omnimux:influencer:task-updated', (ev) => {
      void omnimuxWeb.notifyTaskEvent?.({
        type: 'task-updated',
        ...(ev?.payload?.taskId ? { taskId: String(ev.payload.taskId) } : {}),
        ...(ev?.payload?.kind ? { action: String(ev.payload.kind) } : {}),
      })
    })

    const unsubAuth = window.__omnimuxAuth?.subscribeIdentity?.(() => {
      if (!openedRef.current) return
      void openEmbedded(true)
    })

    return () => {
      stopAction?.()
      unsubCreate?.()
      unsubUpdate?.()
      unsubAuth?.()
    }
  }, [isElectronEmbed, omnimuxWeb, openEmbedded])

  const browserUrl = `${String(config.siteBaseUrl || 'https://omnimux.ai').replace(/\/+$/, '')}/influencer`

  if (!everOpened) return null

  return createElement(
    'div',
    {
      className: 'omnimux-influencer-stage',
      'data-testid': 'omnimux-influencer-stage',
      'data-visible': visible ? 'true' : 'false',
      hidden: !visible,
      style: visible ? undefined : { display: 'none' },
    },
    createElement('div', { className: 'omx-stage-sticky omnimux-influencer-stage-header' }),
    createElement(
      'div',
      {
        ref: viewportRef,
        className: 'omnimux-influencer-stage-body',
        'data-testid': 'omnimux-influencer-viewport',
      },
      status === 'loading'
        ? createElement(
            'div',
            { className: 'omnimux-influencer-status-box', role: 'status', 'aria-busy': 'true' },
            createElement('div', { className: 'omnimux-influencer-status-text' }, translate('loading', '正在连接云端角色工作台...')),
          )
        : status === 'error'
          ? createElement(
              'div',
              { className: 'omnimux-influencer-status-box', role: 'alert' },
              createElement(
                'div',
                { className: 'omnimux-influencer-status-text' },
                errorMessage || translate('embedError', '无法加载角色工作台'),
              ),
              createElement(
                'div',
                { className: 'omnimux-influencer-actions' },
                createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'omnimux-influencer-btn omnimux-influencer-btn-primary',
                    onClick: () => { void openEmbedded(true) },
                  },
                  translate('retry', '重试'),
                ),
                createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'omnimux-influencer-btn',
                    onClick: () => { window.open(browserUrl, '_blank', 'noopener,noreferrer') },
                  },
                  translate('openInBrowser', '在浏览器中打开'),
                ),
              ),
            )
          : status === 'browser-fallback'
            ? createElement(
                'div',
                { className: 'omnimux-influencer-status-box' },
                createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'omnimux-influencer-btn omnimux-influencer-btn-primary',
                    onClick: () => { window.open(browserUrl, '_blank', 'noopener,noreferrer') },
                  },
                  translate('openInBrowser', '在浏览器中打开'),
                ),
              )
            : null,
    ),
  )
}
