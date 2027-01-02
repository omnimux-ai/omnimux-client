import React, { useState, useEffect, useSyncExternalStore, useCallback, useMemo, useRef } from 'react'
import { requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { clampUtf16Safe } from '../utf16.js'
import { AssetHubHeader } from './AssetHubHeader.jsx'
import { AssetHubToolbar } from './AssetHubToolbar.jsx'
import { AssetHubGrid } from './AssetHubGrid.jsx'
import { getGlobalAssetHubNavStore } from '@omnimux/client-shared/asset-hub-store'
import { loadAssetHubData, filterAssetHubItems, adaptCardToAttachmentPayload } from '@omnimux/client-shared/asset-hub-data'
import { getGlobalAttachmentStore } from '@omnimux/client-shared/attachments-store'
import {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  promptForCard,
  removeLibraryPrompt,
  resolveAttachmentAutoPrompt,
} from '@omnimux/client-shared/library-prompt'
import {
  publishActiveSkill,
  readActiveSkill,
  requestSkillAttach,
  subscribeSkillChanged,
} from '@omnimux/client-shared/skill-event'
import { installAssetHubStyles } from './styles/asset-hub-styles.js'
import { ensureAssetCardStyles } from '@omnimux/client-shared/picker-cards/asset-card'
import { ensureProductCardStyles } from '@omnimux/client-shared/picker-cards/product-card'
import { ensureInspirationCardStyles } from '@omnimux/client-shared/picker-cards/inspiration-card'
import { ensureLibraryFlowStyles } from '@omnimux/client-shared/library-flow'

function getAssetHubCardPrompt(item) {
  const title = String(item?.title || item?.name || '').trim()
  if (!title) return ''
  if (item.lane === 'featured') return `请基于模板「${title}」，结合我的产品卖点生成对应视频脚本。`
  if (item.lane === 'assets') return `请参考附件素材「${title}」，进行风格对标与内容生成。`
  if (item.lane === 'inspiration') return `请基于灵感参考「${title}」，提炼其镜头节奏并复刻脚本。`
  if (item.lane === 'products') return `请基于商品「${title}」，分析核心卖点并规划宣传文案。`
  if (item.lane === 'trending') {
    const isImage = item.mediaType === 'image' || item.trending?.type === 'image' || item.formatText === '图文'
    return isImage
      ? `请拆解图文「${title}」的翻页钩子、痛点表达与排版结构。`
      : `请拆解视频「${title}」的前 3 秒钩子与分镜结构。`
  }
  if (item.lane === 'skills') return `为我运行技能「${title}」，指导下一步创作流程。`
  return promptForCard(item)
}

const COMPOSER_EDITOR_SELECTOR = [
  '[data-composer-card] [contenteditable="true"]',
  '[data-lexical-editor="true"]',
  '[data-composer-input="true"]',
  '[data-composer-input]',
  'div[role="textbox"][contenteditable="true"]',
].join(', ')

function normalizeSessionId(id) {
  return typeof id === 'string' && id && id !== 'default' ? id : ''
}

function isElementHidden(el) {
  return Boolean(el?.closest?.('[hidden], [aria-hidden="true"]'))
}

function focusComposerInput(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return
  const active = doc.activeElement
  if (
    active &&
    typeof active.matches === 'function' &&
    active.matches(COMPOSER_EDITOR_SELECTOR) &&
    !isElementHidden(active)
  ) {
    return
  }
  const candidates = [...doc.querySelectorAll(COMPOSER_EDITOR_SELECTOR)]
  const visibleTarget = candidates.find((el) => !isElementHidden(el))
  visibleTarget?.focus?.({ preventScroll: true })
}

function resolvePanelDocument() {
  if (typeof globalThis.document !== 'undefined') return globalThis.document
  return typeof globalThis.window !== 'undefined' ? globalThis.window?.document ?? null : null
}

function resolveWorkbenchApi(propsWorkbench, doc) {
  if (propsWorkbench) return propsWorkbench
  const win = doc?.defaultView || (typeof globalThis.window !== 'undefined' ? globalThis.window : null)
  return win?.__omnimuxWorkbench || (typeof globalThis.window !== 'undefined' ? globalThis.window.__omnimuxWorkbench : null) || null
}

function readRightSidebarFullscreen(doc, wb) {
  if (typeof wb?.isRightSidebarFullscreen === 'function') {
    return Boolean(wb.isRightSidebarFullscreen(doc))
  }
  if (!doc || typeof doc.querySelector !== 'function') return false
  try {
    const isVisiblePanel = (el) => {
      if (!el) return false
      if (typeof el.closest !== 'function') return true
      if (el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') return false
      return !el.parentElement?.closest?.('[hidden], [aria-hidden="true"]')
    }
    const fullscreenPanels = typeof doc.querySelectorAll === 'function'
      ? [...doc.querySelectorAll('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]')]
      : [doc.querySelector('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]')].filter(Boolean)
    if (fullscreenPanels.some(isVisiblePanel)) return true
    if (!doc.querySelector('[data-rightbar-fullscreen="true"]')) return false
    const allPanels = typeof doc.querySelectorAll === 'function'
      ? [...doc.querySelectorAll('[data-sidebar-right-panel]')]
      : [doc.querySelector('[data-sidebar-right-panel]')].filter(Boolean)
    if (allPanels.length > 0 && !allPanels.some(isVisiblePanel)) return false
    const activePanel = allPanels.find(isVisiblePanel)
    return activePanel?.getAttribute?.('data-sidebar-right-panel') !== 'push'
  } catch {
    return false
  }
}

function enterRightSidebarFullscreen(doc, wb) {
  if (typeof wb?.enterRightSidebarFullscreen === 'function') {
    return wb.enterRightSidebarFullscreen(doc)
  }
  if (typeof wb?.setFocus === 'function') {
    wb.setFocus('gui', {}, undefined, { persistUserIntent: false })
    return true
  }
  return false
}

function exitRightSidebarFullscreen(doc, wb) {
  if (typeof wb?.exitRightSidebarFullscreen === 'function') {
    return wb.exitRightSidebarFullscreen(doc)
  }
  if (typeof wb?.setFocus === 'function') {
    wb.setFocus('split')
    return true
  }
  return false
}

/**
 * 右栏素材工作台（Asset Hub Panel）
 * 彻底废除旧全屏弹窗，作为右侧边栏第三栏原生工作台运行。
 */
export function AssetHubPanel(props) {
  const isEn = Boolean(props?.isEn)
  const workbenchProp = props.workbench
  useEffect(() => {
    const doc = resolvePanelDocument()
    ensureAssetCardStyles(doc)
    ensureProductCardStyles(doc)
    ensureInspirationCardStyles(doc)
    ensureLibraryFlowStyles(doc)
    return installAssetHubStyles(doc)
  }, [])

  const navStore = getGlobalAssetHubNavStore()
  const attachmentStore = getGlobalAttachmentStore()

  // 1. 订阅导航状态机
  const navState = useSyncExternalStore(
    navStore.subscribe,
    navStore.getSnapshot,
    navStore.getSnapshot
  )
  const { activeTab, secondaryFilters, searchQuery } = navState
  const currentFilter = secondaryFilters[activeTab] || '全部'

  // 2. 宿主全屏状态跟踪
  const [isFullscreen, setIsFullscreen] = useState(() => {
    const doc = resolvePanelDocument()
    return readRightSidebarFullscreen(doc, resolveWorkbenchApi(workbenchProp, doc))
  })

  useEffect(() => {
    const doc = resolvePanelDocument()
    const updateFs = () => {
      const fs = readRightSidebarFullscreen(doc, resolveWorkbenchApi(workbenchProp, doc))
      setIsFullscreen(fs)
      navStore.setIsFullscreen(fs)
    }

    updateFs()

    const onKeyDown = (e) => {
      const wb = resolveWorkbenchApi(workbenchProp, doc)
      if (e.key === 'Escape' && readRightSidebarFullscreen(doc, wb)) {
        e.preventDefault()
        exitRightSidebarFullscreen(doc, wb)
        updateFs()
      }
    }

    const observer = doc?.defaultView?.MutationObserver
      ? new doc.defaultView.MutationObserver(updateFs)
      : null

    if (observer && doc?.documentElement) {
      observer.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['data-sidebar-right-panel', 'data-rightbar-fullscreen', 'hidden', 'aria-hidden'],
        subtree: true,
      })
    }

    doc?.defaultView?.addEventListener?.('keydown', onKeyDown)

    return () => {
      observer?.disconnect()
      doc?.defaultView?.removeEventListener?.('keydown', onKeyDown)
    }
  }, [navStore, workbenchProp])

  // 3. 订阅当前会话与附件列表（优先经 __omnimuxWorkbench.getCurrentSessionId() 取真正在屏会话）
  const workbench = props.workbench || (typeof window !== 'undefined' ? window.__omnimuxWorkbench : null)
  const workbenchSessionId = useSyncExternalStore(
    useCallback((listener) => {
      if (typeof workbench?.subscribe === 'function') {
        return workbench.subscribe(listener)
      }
      return () => {}
    }, [workbench]),
    () => {
      try {
        return workbench?.getCurrentSessionId?.() || ''
      } catch (err) {
        console.debug('[omnimux-assets] AssetHubPanel workbench session lookup failed:', err)
        return ''
      }
    },
    () => '',
  )
  const currentSessionFromStore = useSyncExternalStore(
    useCallback((listener) => {
      if (typeof props.sessions?.list?.subscribe === 'function') {
        return props.sessions.list.subscribe(listener)
      }
      return () => {}
    }, [props.sessions?.list]),
    () => props.sessions?.list?.getSnapshot?.()?.current,
    () => props.sessions?.list?.getSnapshot?.()?.current
  )
  const explicitSessionId =
    normalizeSessionId(props.sessionId) ||
    normalizeSessionId(workbenchSessionId) ||
    normalizeSessionId(currentSessionFromStore) ||
    normalizeSessionId(attachmentStore.getActiveSessionId())
  const resolvedSessionId = explicitSessionId || attachmentStore.getActiveSessionId()
  const attachments = useSyncExternalStore(
    useCallback((listener) => attachmentStore.subscribe(resolvedSessionId, listener), [attachmentStore, resolvedSessionId]),
    () => attachmentStore.getSnapshot(resolvedSessionId),
    () => attachmentStore.getSnapshot(resolvedSessionId)
  )

  const attachedIds = useMemo(() => {
    const ids = new Set()
    for (const att of attachments) {
      if (att.entityId) ids.add(att.entityId)
      if (att.id) ids.add(att.id)
    }
    return ids
  }, [attachments])

  const [composerDraft, setComposerDraft] = useState('')
  const [activeSkill, setActiveSkill] = useState(() => {
    const doc = resolvePanelDocument()
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
    return readActiveSkill(win)
  })

  useEffect(() => {
    const doc = resolvePanelDocument()
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
    setActiveSkill(readActiveSkill(win))
    const unsubscribeSkill = subscribeSkillChanged(setActiveSkill, win)
    try {
      const initial = win?.__omnimuxComposerActions?.getDraft?.()
      setComposerDraft(String(initial || ''))
    } catch (err) {
      console.debug('[omnimux-assets] AssetHubPanel initial draft read failed:', err)
      setComposerDraft('')
    }
    if (!win || typeof win.addEventListener !== 'function') {
      return () => {
        unsubscribeSkill?.()
      }
    }
    const handleDraftChanged = (event) => {
      const detail = event?.detail || {}
      const targetSession = normalizeSessionId(detail.sessionId)
      if (targetSession && explicitSessionId && targetSession !== explicitSessionId) return
      setComposerDraft(String(detail.draft || ''))
    }
    win.addEventListener(COMPOSER_DRAFT_CHANGED_EVENT, handleDraftChanged)
    return () => {
      unsubscribeSkill?.()
      win.removeEventListener(COMPOSER_DRAFT_CHANGED_EVENT, handleDraftChanged)
    }
  }, [explicitSessionId])

  // 4. 数据加载
  const [data, setData] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [pendingUploads, setPendingUploads] = useState([])
  const uploadingRef = useRef(false)
  const inFlightPathsRef = useRef(new Set())

  // 提示反馈
  const [notice, setNotice] = useState(null)
  const noticeTimerRef = useRef(null)

  const showNotice = useCallback((msg) => {
    if (!msg) return
    if (typeof props.notify === 'function') {
      props.notify(msg)
    } else {
      setNotice(msg)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = setTimeout(() => {
        setNotice(null)
      }, 2000)
    }
  }, [props.notify])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    let active = true
    const controller = new AbortController()

    setLoading(true)
    setError(null)

    loadAssetHubData(activeTab, { signal: controller.signal })
      .then((items) => {
        if (!active) return
        setData(items)
        setLoading(false)
      })
      .catch((err) => {
        if (!active) return
        if (err.name === 'AbortError') return
        setError(err)
        setLoading(false)
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [activeTab, reloadToken])

  // 5. 过滤后的卡片与已选状态映射（覆盖附件型与纯 Prompt 模板/技能卡）
  const displayItems = useMemo(() => {
    const filtered = filterAssetHubItems(data, currentFilter, searchQuery)
    if (activeTab !== 'assets' || pendingUploads.length === 0) return filtered
    return [...pendingUploads, ...filtered]
  }, [activeTab, data, currentFilter, searchQuery, pendingUploads])

  const selectedCardIds = useMemo(() => {
    const ids = new Set(attachedIds)
    const activeSlug = String(activeSkill?.id || activeSkill?.slug || activeSkill?.skill || '')
    for (const item of data) {
      if (!item?.id || item.lane !== 'skills') continue
      const itemSlug = String(item.raw?.skill || item.skill || '')
      if (activeSlug && (activeSlug === item.id || (itemSlug && activeSlug === itemSlug))) {
        ids.add(item.id)
        continue
      }
      if (composerDraft) {
        const cardPrompt = getAssetHubCardPrompt(item)
        if (cardPrompt && draftContainsLibraryPrompt(composerDraft, cardPrompt)) {
          ids.add(item.id)
        }
      }
    }
    return ids
  }, [activeSkill, attachedIds, composerDraft, data])

  // 6. 交互处理
  const revealConversationIfHidden = (doc, wb) => {
    const hasCollapsedAttr = Boolean(doc?.documentElement?.hasAttribute?.('data-omnimux-conversation-collapsed'))
    const needsReveal = readRightSidebarFullscreen(doc, wb) || hasCollapsedAttr
    if (!needsReveal) return
    let revealed = false
    if (typeof wb?.ensureConversationVisible === 'function') {
      try {
        wb.ensureConversationVisible()
        revealed = true
      } catch (err) {
        console.debug('[omnimux-assets] AssetHubPanel ensureConversationVisible failed:', err)
      }
    }
    if (!revealed) {
      try {
        exitRightSidebarFullscreen(doc, wb)
      } catch (err) {
        console.debug('[omnimux-assets] AssetHubPanel exitRightSidebarFullscreen failed:', err)
      }
    }
    setIsFullscreen(false)
    navStore.setIsFullscreen(false)
  }

  const handleToggleFullscreen = () => {
    const doc = resolvePanelDocument()
    const wb = resolveWorkbenchApi(workbenchProp, doc)
    if (readRightSidebarFullscreen(doc, wb)) {
      exitRightSidebarFullscreen(doc, wb)
      setIsFullscreen(false)
      navStore.setIsFullscreen(false)
    } else {
      enterRightSidebarFullscreen(doc, wb)
      setIsFullscreen(true)
      navStore.setIsFullscreen(true)
    }
  }

  const handleCollapse = () => {
    const doc = resolvePanelDocument()
    const wb = resolveWorkbenchApi(workbenchProp, doc)
    return wb?.closePanel?.() ?? wb?.closeWorkbenchPanel?.()
  }

  const handleAttach = (item) => {
    if (!item || item.pending === true) return
    const payload = adaptCardToAttachmentPayload(item)
    const prompt = getAssetHubCardPrompt(item)
    const doc = resolvePanelDocument()
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
    const wb = resolveWorkbenchApi(workbenchProp, doc)

    const dispatchPromptEvent = (mode) => {
      if (!prompt) return { handled: false }
      const promptEvent = win && typeof win.CustomEvent === 'function'
        ? new win.CustomEvent(LIBRARY_STAGE_PROMPT_EVENT, {
            detail: { prompt, sessionId: explicitSessionId || undefined, mode },
            cancelable: true,
          })
        : null
      if (promptEvent) {
        win.dispatchEvent(promptEvent)
      }
      if (mode === 'append' && typeof props.onPrompt === 'function') {
        props.onPrompt(prompt, resolvedSessionId)
      }
      const handled = Boolean(promptEvent?.defaultPrevented || (mode === 'append' && typeof props.onPrompt === 'function'))
      if (handled) {
        setComposerDraft((prev) => (mode === 'remove' ? removeLibraryPrompt(prev, prompt) : mergeLibraryPrompt(prev, prompt)))
      }
      return { handled }
    }

    // 1. 纯 Prompt/技能卡（如 Skills）：不进入 AttachmentStore，联动输入框与底部技能胶囊
    if (!payload) {
      if (!prompt) return
      const isAlreadySelected = Boolean(item?.id && selectedCardIds.has(item.id))
      const mode = isAlreadySelected ? 'remove' : 'append'
      revealConversationIfHidden(doc, wb)
      const { handled } = dispatchPromptEvent(mode)
      if (handled) {
        if (item?.lane === 'skills' && win) {
          const skillSlug = String(item.raw?.skill || item.skill || item.id || '')
          if (mode === 'append') {
            requestSkillAttach({
              id: item.id,
              slug: skillSlug,
              skill: skillSlug,
              name: item.title,
              title: item.title,
              summary: item.raw?.summaryZh || item.raw?.summary || '',
              category: item.raw?.category || '',
              origin: 'custom',
            }, win)
          } else {
            const curSlug = String(activeSkill?.id || activeSkill?.slug || activeSkill?.skill || '')
            if (curSlug && (curSlug === item.id || (skillSlug && curSlug === skillSlug))) {
              publishActiveSkill(null, win)
            }
          }
        }
        focusComposerInput(doc)
      } else if (mode === 'remove') {
        focusComposerInput(doc)
        showNotice(isEn ? 'Cannot remove skill automatically; edit the composer directly' : '当前输入框暂无法自动撤回，请手动编辑')
      } else {
        showNotice(isEn ? 'Composer is not ready' : '当前会话输入框未就绪')
      }
      return
    }

    // 2. 附件型卡片（featured / assets / inspiration / products / trending）：双向同步 AttachmentStore 与提示词
    revealConversationIfHidden(doc, wb)
    const existingAttachment = attachments.find(
      (att) => att && (att.entityId === payload.entityId || (item?.id && att.id === item.id)),
    )
    if (existingAttachment) {
      attachmentStore.removeAttachment(resolvedSessionId, existingAttachment.id)
      const remaining = attachmentStore.getSnapshot(resolvedSessionId) || []
      const stillShared = Boolean(prompt && remaining.some((att) => resolveAttachmentAutoPrompt(att) === prompt))
      if (prompt && !stillShared) {
        const { handled } = dispatchPromptEvent('remove')
        if (!handled && draftContainsLibraryPrompt(composerDraft, prompt)) {
          showNotice(isEn ? 'Cannot remove template automatically; edit the composer directly' : '当前输入框暂无法自动撤回，请手动编辑')
        }
      }
      focusComposerInput(doc)
      return
    }

    if (prompt) {
      payload.metadata = { ...(payload.metadata || {}), autoPrompt: prompt }
    }
    const result = attachmentStore.addAttachment(resolvedSessionId, payload)
    if (!result.ok) {
      if (result.reason === 'duplicate') {
        const dupMsg = props.t?.('composerAdd.toast.duplicate') || (isEn ? 'Already added' : '已在附件列表中')
        showNotice(dupMsg)
        focusComposerInput(doc)
      } else if (result.reason === 'quota-exceeded') {
        showNotice(props.t?.('composerAdd.toast.quota') || (isEn ? 'Attachment limit reached' : '附件数量已达上限'))
      } else {
        showNotice(isEn ? 'Could not add attachment' : '添加失败')
      }
      return
    }

    if (win && typeof win.CustomEvent === 'function') {
      win.dispatchEvent(new win.CustomEvent('omnimux:attachments:reveal', {
        detail: { sessionId: resolvedSessionId },
      }))
    }
    if (prompt) {
      dispatchPromptEvent('append')
    }
    focusComposerInput(doc)
  }

  const deriveUploadAssetName = (filePath) => {
    const cleaned = String(filePath ?? '').replace(/\/+$/, '')
    const parts = cleaned.split(/[/\\]/)
    const base = parts[parts.length - 1] || ''
    const dot = base.lastIndexOf('.')
    const stem = dot > 0 ? base.slice(0, dot) : base
    const sanitized = clampUtf16Safe(stem.replace(/[/\\:\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim(), 40).trim()
    return sanitized || (isEn ? 'Uploaded asset' : '上传素材')
  }

  const handlePrimaryAction = async () => {
    const doc = resolvePanelDocument()
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
    if (activeTab === 'products') {
      const wb = resolveWorkbenchApi(workbenchProp, doc)
      const intent = { mode: 'create', kind: 'physical' }
      if (win) {
        win.__omnimuxProductsIntent = intent
      }
      if (typeof wb?.open === 'function') {
        wb.open({ tabId: 'omnimux-assets:library', meta: { filterType: 'product' } })
      }
      if (win && typeof win.dispatchEvent === 'function' && typeof win.CustomEvent === 'function') {
        win.dispatchEvent(new win.CustomEvent('omnimux-products:open', { detail: intent }))
      }
      return
    }
    if (uploadingRef.current) return
    const fetchFn = props.fetchImpl || (typeof window !== 'undefined' ? window.fetch : globalThis.fetch)
    if (typeof fetchFn !== 'function') {
      showNotice(isEn ? 'Upload service is unavailable' : '上传服务未就绪')
      return
    }
    uploadingRef.current = true
    let registeredPaths = []
    let pendingId = ''
    try {
      const picked = await requestFilePicker(
        {
          kind: 'file',
          multiple: true,
          prompt: isEn ? 'Choose files to upload' : '选择要添加的文件',
        },
        async () => {
          const pickRes = await fetchFn('/omnimux/assets/pick', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ kind: 'file' }),
          })
          let pickData = {}
          try {
            pickData = await pickRes.json()
          } catch (parseErr) {
            console.warn('[omnimux-assets] AssetHubPanel pick response parse failed:', parseErr?.message || parseErr)
            pickData = {}
          }
          return { ok: pickRes.ok, status: pickRes.status, body: pickData }
        },
        props.desktop ?? (typeof window !== 'undefined' ? window.dshDesktop : globalThis.dshDesktop),
      )
      if (!picked?.ok) {
        throw new Error(picked?.body?.message || picked?.body?.error || (isEn ? 'Upload failed' : '上传失败'))
      }
      const pickedPaths = Array.isArray(picked.body?.paths) && picked.body.paths.length > 0
        ? picked.body.paths.filter((p) => typeof p === 'string' && p !== '')
        : (typeof picked.body?.path === 'string' && picked.body.path ? [picked.body.path] : [])
      const uniquePaths = [...new Set(pickedPaths)].filter((p) => !inFlightPathsRef.current.has(p))
      if (uniquePaths.length === 0) return

      registeredPaths = uniquePaths
      for (const path of registeredPaths) inFlightPathsRef.current.add(path)
      setUploading(true)
      const baseName = deriveUploadAssetName(uniquePaths[0])
      pendingId = `pending:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
      const pendingCard = {
        id: pendingId,
        lane: 'assets',
        pending: true,
        title: baseName,
        name: baseName,
        formatText: isEn ? 'UPLOADING' : '上传中',
        raw: { id: pendingId, name: baseName, pending: true },
      }
      setPendingUploads((prev) => [pendingCard, ...prev])

      const payloadFiles = uniquePaths.map((realPath) => ({ real_path: realPath }))
      const postAsset = async (assetName) => {
        const res = await fetchFn('/omnimux/assets/library', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: assetName, type: 'custom', files: payloadFiles }),
        })
        let resData = {}
        try {
          resData = await res.json()
        } catch (parseErr) {
          console.warn('[omnimux-assets] AssetHubPanel create response parse failed:', parseErr?.message || parseErr)
          resData = {}
        }
        return { res, resData }
      }
      let { res, resData } = await postAsset(baseName)
      if (!res.ok && res.status === 409) {
        const suffix = ` ${Date.now().toString(36).slice(-4)}`
        const retryName = clampUtf16Safe(baseName, 40 - suffix.length) + suffix
        ;({ res, resData } = await postAsset(retryName))
      }
      if (!res.ok) {
        throw new Error(resData?.message || resData?.error || (isEn ? `Upload failed (${res.status})` : `上传失败 (${res.status})`))
      }
      setReloadToken((prev) => prev + 1)
    } catch (err) {
      showNotice(err instanceof Error ? err.message : (isEn ? 'Upload failed' : '上传失败'))
    } finally {
      for (const path of registeredPaths) inFlightPathsRef.current.delete(path)
      if (pendingId) {
        setPendingUploads((prev) => prev.filter((item) => item.id !== pendingId))
      }
      uploadingRef.current = false
      setUploading(false)
    }
  }

  return (
    <div className={`omx-hub-panel${isFullscreen ? ' is-fullscreen' : ''}`}>
      {/* 顶栏 */}
      <AssetHubHeader
        activeTab={activeTab}
        isFullscreen={isFullscreen}
        onTabChange={(tab) => navStore.setActiveTab(tab)}
        onToggleFullscreen={handleToggleFullscreen}
        onCollapse={handleCollapse}
        isEn={isEn}
      />

      {notice ? (
        <div className="omx-hub-notice-toast" role="status" aria-live="polite">
          {notice}
        </div>
      ) : null}

      {/* 工具栏 */}
      <AssetHubToolbar
        activeTab={activeTab}
        currentFilter={currentFilter}
        searchQuery={searchQuery}
        onFilterChange={(f) => navStore.setSecondaryFilter(activeTab, f)}
        onSearchChange={(q) => navStore.setSearchQuery(q)}
        onActionClick={handlePrimaryAction}
        actionLoading={activeTab === 'assets' && uploading}
        actionDisabled={activeTab === 'assets' && uploading}
        isEn={isEn}
      />

      {/* 卡片滚动流 */}
      <div className="omx-hub-content">
        <AssetHubGrid
          activeTab={activeTab}
          items={displayItems}
          attachedIds={selectedCardIds}
          loading={loading}
          error={error}
          isSearching={Boolean(searchQuery.trim())}
          isEn={isEn}
          onAttach={handleAttach}
          onRetry={() => setReloadToken((prev) => prev + 1)}
          onClearSearch={() => navStore.setSearchQuery('')}
          onPrimaryAction={handlePrimaryAction}
          actionLoading={activeTab === 'assets' && uploading}
          actionDisabled={activeTab === 'assets' && uploading}
        />
      </div>
    </div>
  )
}
