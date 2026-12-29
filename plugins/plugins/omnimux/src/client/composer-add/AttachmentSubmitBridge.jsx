import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { focusEditorElement } from '@omnimux/client-shared/focus-editor'
import { detectOffset } from '../attachments/linkReference.ts'
import { getCreativePresetsStore } from '@omnimux/client-shared/presets/store'
import { getComposerModeStore } from '../composer-mode/composer-mode-store.js'
import { compileCreativePrompt } from '@omnimux/client-shared/presets/compiler'
import { getGlobalShadowContextStore } from '../reference/shadow-context.ts'
import { submittedAttachmentStore } from '../attachments/submittedAttachmentStore.ts'
import {
  isQuickLinkChipTarget,
  quickLinkChipMarkdown,
  quickLinkChipSelectorFor,
} from '../composer-quick-shortcuts/linkChip.js'
import { notifyQuickLinkChipChange, resolveComposerCard } from '../composer-quick-shortcuts/dom.js'
import { publishActiveSkill, readActiveSkill, subscribeSkillChanged } from '@omnimux/client-shared/skill-event'
import { draftHasSkillToken, findSkillTokenRange, removeSkillTokenFromDraft } from './skill-token.ts'
import {
  COMPOSER_DRAFT_CHANGED_EVENT,
  LIBRARY_STAGE_PROMPT_EVENT,
  draftContainsLibraryPrompt,
  mergeLibraryPrompt,
  removeLibraryPrompt,
} from '@omnimux/client-shared/library-prompt'

/**
 * 立即把本会话的 viewport 信封推给宿主，不等 2s 心跳。
 *
 * 附件真源只经宿主原生 `agent/pre-step` 注入抵达模型（`getUiContext().attachedContextText`），
 * 而信封按会话缓存：新建会话后在心跳到达前就发送时，宿主可能还没有该会话的信封。
 * 发送这一刻补推一次，把「附件路径到不了模型」的窗口关掉。
 */
function pushViewportNow() {
  try {
    if (typeof window === 'undefined') return
    window.__omnimuxHubEvents?.pushViewport?.()
  } catch {}
}

/** Session-scoped owner actions keep attachment text in the official input snapshot. */
export function AttachmentSubmitBridge({ sessionId, useInput, inputActions, insertText, attachmentStore, attachmentAdmission, clipComposer, getCurrentSessionId, t = key => key }) {
  const input = useInput(value => value)
  const live = useRef(null)
  const anchor = useRef(null)
  const pending = useRef(null)
  const pendingResumeRef = useRef(null)
  const blockedPointerRef = useRef(false)
  const armedCountRef = useRef(0)
  const [notice, setNotice] = useState(null)
  live.current = { input, inputActions, insertText }

  // 斜杠 token 与全局 active skill 的只读同步：origin=slash 的 active skill
  // 一旦从 draft 中消失，就清除全局激活态/胶囊；不向正文补任何文本。
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const syncDraftTokenState = () => {
      const active = readActiveSkill()
      if (!active || active.origin !== 'slash') return
      const slug = String(active.slug || active.skill || '')
      if (!slug) return
      const draft = live.current?.input?.draft || ''
      if (!draftHasSkillToken(draft, slug)) publishActiveSkill(null)
    }
    syncDraftTokenState()
    // 事件用于外部清除/切换时同步；draft 真正更新后再判断，避免 onPick 发布
    // active skill 与官方插入 token 之间的瞬时空窗误清。
    const unsubscribe = subscribeSkillChanged((skill) => {
      if (skill === null || skill?.origin === 'slash') {
        setTimeout(() => {
          try { syncDraftTokenState() } catch {}
        }, 0)
      }
    }, window)
    return () => {
      try { unsubscribe() } catch {}
    }
  }, [input.draft, sessionId])

  useLayoutEffect(() => () => {
    clearTimeout(pending.current?.timer)
    pending.current = null
    pendingResumeRef.current = null
    blockedPointerRef.current = false
    setNotice(null)
  }, [sessionId])

  // Consumption requires a published public snapshot, not a mutation receipt alone.
  useLayoutEffect(() => {
    const operation = pending.current
    if (!operation) return
    if (operation.sessionId !== sessionId) {
      pending.current = null
      pendingResumeRef.current = null
      setNotice(null)
      return
    }
    if (!operation.accepted || operation.unconfirmed) return
    const revisioned = Number.isSafeInteger(operation.revision)
    if (revisioned ? input.draftRev === operation.revision : input.draft === operation.before) return
    clearTimeout(operation.timer)
    pending.current = null
    if ((!revisioned || input.draftRev > operation.revision) && input.draft === operation.draft
      && JSON.stringify(input.occurrences || []) === operation.occurrences) {
      const canAutoResume = !operation.unconfirmed && typeof operation.resumeSubmit === 'function'
      operation.consume()
      if (canAutoResume) {
        setNotice(null)
        pendingResumeRef.current = { sessionId, resumeSubmit: operation.resumeSubmit }
      } else {
        setNotice('ready')
      }
    } else {
      setNotice('changed')
    }
  })

  // Run auto-resume after all layout effects commit so capture listeners are active.
  useEffect(() => {
    const queued = pendingResumeRef.current
    if (!queued) return
    pendingResumeRef.current = null
    if (queued.sessionId !== sessionId || !queued.resumeSubmit()) {
      setNotice('ready')
    }
  })

  // 广播当前会话草稿快照，供右栏素材工作台同步选中状态
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.CustomEvent !== 'function') return undefined
    try {
      window.dispatchEvent(new window.CustomEvent(COMPOSER_DRAFT_CHANGED_EVENT, {
        detail: { sessionId, draft: String(input?.draft || '') },
      }))
    } catch (err) {
      console.debug('[AttachmentSubmitBridge] draft-changed dispatch failed:', err)
    }
    return undefined
  }, [sessionId, input?.draft])

  // 跨组件输入框草稿同步桥接 (供 ComposerModeTabs 模式切换时清空/恢复输入框)
  useLayoutEffect(() => {
    if (typeof window === 'undefined') return
    window.__omnimuxComposerActions = {
      // 回执契约：只有真的把草稿交给了官方输入框才回 true。
      // `inputActions.setDraft` 缺失、或调用抛错时回 false——消费方（输入框下方的
      // 四条快捷方式）据此整条不生效，不会出现「输入框没变、卡槽与技能已变」的错位。
      setDraft: (text) => {
        try {
          const actions = live.current?.inputActions
          if (live.current?.input?.occurrences?.length) return false
          if (!actions || typeof actions.setDraft !== 'function') {
            console.warn('[AttachmentSubmitBridge] setDraft unavailable: input actions not mounted')
            return false
          }
          actions.setDraft(text)
          return true
        } catch (err) {
          console.warn('[AttachmentSubmitBridge] setDraft failed:', err)
          return false
        }
      },
      getDraft: () => live.current?.input?.draft || '',
      // 在草稿末尾追加文本，优先走 revision 守卫的 insertText 以保留已有 @ /skill 芯片；
      // 仅当无 chips 且宿主无 insertText 时回退 setDraft。
      appendText: (text) => {
        const addition = typeof text === 'string' ? text.trim() : ''
        if (!addition) return { ok: false, reason: 'empty-text' }
        try {
          const current = live.current?.input
          const actions = live.current?.inputActions
          if (!current || typeof current.draft !== 'string') {
            return { ok: false, reason: 'input-unavailable' }
          }
          if (current.phase && current.phase !== 'plain') {
            return { ok: false, reason: 'input-not-editable' }
          }
          const prefix = current.draft.trim() ? '\n' : ''
          const payload = `${prefix}${addition}`
          const occurrences = Array.isArray(current.occurrences) ? current.occurrences : []
          const insertFn = typeof live.current?.insertText === 'function'
            ? live.current.insertText
            : (typeof actions?.insertText === 'function' ? actions.insertText : null)
          if (insertFn && Number.isSafeInteger(current.draftRev)) {
            const end = detectOffset({ ...current, occurrences }, current.draft.length)
            if (end === null) return { ok: false, reason: 'offset-unavailable' }
            const applied = insertFn(payload, { start: end, end, draftRev: current.draftRev })
            if (applied !== true) return { ok: false, reason: 'insert-rejected' }
            focusEditorElement()
            return { ok: true }
          }
          if (occurrences.length > 0) {
            return { ok: false, reason: 'chips-require-insert-text' }
          }
          if (!actions || typeof actions.setDraft !== 'function') {
            return { ok: false, reason: 'set-draft-unavailable' }
          }
          const nextDraft = `${current.draft}${payload}`
          if (actions.setDraft(nextDraft) === false) {
            return { ok: false, reason: 'set-draft-rejected' }
          }
          focusEditorElement()
          return { ok: true }
        } catch (err) {
          console.warn('[AttachmentSubmitBridge] appendText failed:', err)
          return { ok: false, reason: err instanceof Error ? err.message : 'append-failed' }
        }
      },
      // 删除输入框内的一个原生 /slug token；优先用 revision 守卫的 insertText，
      // 保留正文中的附件/链接 chip；没有 insertText 时才回退 setDraft。
      removeSkillToken: (slug) => {
        try {
          const current = live.current?.input
          const actions = live.current?.inputActions
          if (!current || typeof current.draft !== 'string' || !actions) return false
          const range = findSkillTokenRange(current.draft, slug)
          if (!range) return false
          if (Number.isSafeInteger(current.draftRev) && typeof actions.insertText === 'function') {
            return actions.insertText('', { start: range.start, end: range.end, draftRev: current.draftRev }) !== false
          }
          if (typeof actions.setDraft === 'function') {
            const next = removeSkillTokenFromDraft(current.draft, slug)
            if (next === current.draft) return false
            actions.setDraft(next)
            return true
          }
          return false
        } catch (err) {
          console.warn('[AttachmentSubmitBridge] removeSkillToken failed:', err)
          return false
        }
      },
      // 把用户视线带到附件区：附件导轨监听后滚动到可见、高亮最新卡片，这里补上输入框焦点。
      // 事件名与 AttachmentTray 的 REVEAL_ATTACHMENTS_EVENT 一致；按既有跨插件惯例写字面量，避免引入组件模块。
      revealAttachments: () => {
        try {
          window.dispatchEvent(new CustomEvent('omnimux:attachments:reveal', { detail: { sessionId } }))
        } catch (err) {
          console.warn('[AttachmentSubmitBridge] revealAttachments failed:', err)
        }
        focusEditorElement()
      },
    }
    const handleSetDraftEvent = (e) => {
      const { sessionId: targetSessionId, draft } = e.detail || {}
      if ((!targetSessionId || targetSessionId === sessionId) && !live.current?.input?.occurrences?.length) {
        try {
          live.current?.inputActions?.setDraft?.(draft || '')
        } catch (err) {
          console.debug('[AttachmentSubmitBridge] set-draft event failed:', err)
        }
      }
    }
    const focusScopedEditor = () => {
      const scope = anchor.current?.closest?.('[data-phase]')
        || anchor.current?.ownerDocument
        || (typeof document !== 'undefined' ? document : null)
      focusEditorElement(scope, { preventScroll: true })
    }
    const notifyDraftChanged = (nextDraft) => {
      if (typeof window === 'undefined' || typeof window.CustomEvent !== 'function') return
      try {
        window.dispatchEvent(new window.CustomEvent(COMPOSER_DRAFT_CHANGED_EVENT, {
          detail: { sessionId, draft: nextDraft },
        }))
      } catch (err) {
        console.debug('[AttachmentSubmitBridge] draft-changed notify failed:', err)
      }
    }
    const handleLibraryStagePrompt = (event) => {
      if (event?.defaultPrevented) return
      const detail = event?.detail || {}
      const prompt = String(detail.prompt || '').trim()
      if (!prompt) return

      const rawTarget = typeof detail.sessionId === 'string' ? detail.sessionId : ''
      const explicitSessionId = rawTarget && rawTarget !== 'default' ? rawTarget : ''
      const activeSessionId = typeof getCurrentSessionId === 'function' ? getCurrentSessionId() : ''
      if (explicitSessionId) {
        if (explicitSessionId !== sessionId) return
      } else if (activeSessionId && activeSessionId !== sessionId) {
        return
      }

      const currentInput = live.current?.input || {}
      if (currentInput.phase && currentInput.phase !== 'plain') return

      const mode = detail.mode === 'remove' ? 'remove' : 'append'
      const currentDraft = String(currentInput.draft || '')
      const hasOccurrences = Boolean(currentInput.occurrences?.length)

      if (mode === 'remove') {
        if (!draftContainsLibraryPrompt(currentDraft, prompt)) {
          event.preventDefault?.()
          focusScopedEditor()
          return
        }
        if (hasOccurrences) {
          focusScopedEditor()
          return
        }
        const actions = live.current?.inputActions
        if (!actions || typeof actions.setDraft !== 'function') return
        const nextDraft = removeLibraryPrompt(currentDraft, prompt)
        let applied = false
        try {
          applied = actions.setDraft(nextDraft) !== false
        } catch (err) {
          console.warn('[AttachmentSubmitBridge] remove library prompt failed:', err)
          applied = false
        }
        if (!applied) return
        live.current = { ...live.current, input: { ...currentInput, draft: nextDraft } }
        event.preventDefault?.()
        notifyDraftChanged(nextDraft)
        focusScopedEditor()
        return
      }

      const merged = mergeLibraryPrompt(currentDraft, prompt)
      if (merged === currentDraft) {
        event.preventDefault?.()
        focusScopedEditor()
        return
      }

      if (hasOccurrences) {
        const insert = live.current?.insertText
        if (typeof insert !== 'function' || !Number.isSafeInteger(currentInput.draftRev)) return
        const end = detectOffset(
          { ...currentInput, occurrences: currentInput.occurrences || [] },
          currentDraft.length,
        )
        if (end === null) return
        const suffix = currentDraft.trim() ? `\n${prompt}` : prompt
        let applied = false
        try {
          applied = insert(suffix, { start: end, end, draftRev: currentInput.draftRev }) === true
        } catch (err) {
          console.warn('[AttachmentSubmitBridge] insertText library prompt failed:', err)
          applied = false
        }
        if (!applied) return
        event.preventDefault?.()
        focusScopedEditor()
        return
      }

      const actions = live.current?.inputActions
      if (!actions || typeof actions.setDraft !== 'function') return
      let applied = false
      try {
        applied = actions.setDraft(merged) !== false
      } catch (err) {
        console.warn('[AttachmentSubmitBridge] setDraft library prompt failed:', err)
        applied = false
      }
      if (!applied) return
      live.current = { ...live.current, input: { ...currentInput, draft: merged } }
      event.preventDefault?.()
      notifyDraftChanged(merged)
      focusScopedEditor()
    }
    window.addEventListener('omnimux:composer:set-draft', handleSetDraftEvent)
    window.addEventListener(LIBRARY_STAGE_PROMPT_EVENT, handleLibraryStagePrompt)
    return () => {
      window.removeEventListener('omnimux:composer:set-draft', handleSetDraftEvent)
      window.removeEventListener(LIBRARY_STAGE_PROMPT_EVENT, handleLibraryStagePrompt)
      if (window.__omnimuxComposerActions?.setDraft) {
        window.__omnimuxComposerActions = null
      }
    }
  }, [sessionId])
  useLayoutEffect(() => {
    const root = anchor.current?.closest('[data-phase]')
    if (!root) return
    const doc = root.ownerDocument
    const sendSelector = 'button[aria-label="Send message"],button[aria-label="发送消息"],[data-send-button]'
    const send = target => target?.closest?.(sendSelector)
    const belongs = target => root.contains(target) && getCurrentSessionId() === sessionId
    const stop = event => { event.preventDefault(); event.stopImmediatePropagation() }
    const resumeSubmit = () => {
      if (getCurrentSessionId() !== sessionId) return false
      const btn = root.querySelector?.(sendSelector)
      if (!btn || btn.disabled) return false
      // Clear any pointerdown block from the intercepted initial tap so the
      // programmatic resend re-evaluates check() cleanly and verifies real arm().
      blockedPointerRef.current = false
      const before = armedCountRef.current
      btn.click()
      return armedCountRef.current > before
    }
    const check = () => {
      const { input: value, inputActions: actions } = live.current
      const attachments = attachmentStore.getSnapshot(sessionId)
      let draft = value.draft

      // 双通道发送语义：原生斜杠 token 原样保留在 draft 中，由 Host 的
      // dsh-tool-skill 按 token 加载；自定义技能只显示胶囊/名称，不向正文补斜杠。

      if (pending.current) {
        const operation = pending.current
        const canRecheck = operation.unconfirmed && operation.revisionBound
          && Number.isSafeInteger(value.draftRev) && value.draftRev > operation.revision
          && value.phase === 'plain'
        if (!canRecheck) {
          setNotice(operation.unconfirmed
            ? (operation.revisionBound ? 'unconfirmed' : 'legacyUnconfirmed') : 'waiting')
          return false
        }
        // A newer revision invalidates the old CAS. Reconcile only on this explicit send.
        pending.current = null
      }
      // Only legacy chips inside this session card are reconciled. Native references
      // already belong to the host draft; global tokens cannot prove session ownership.
      const scope = resolveComposerCard(anchor.current)
      const chips = ['video', 'product'].map(kind => {
        const node = scope?.querySelector?.(quickLinkChipSelectorFor(kind))
        return { kind, node, url: node?.querySelector?.('input')?.value?.trim() || '' }
      }).filter(chip => chip.url)
      const appendBlock = block => {
        if (block) draft += `${draft ? '\n\n' : ''}${block}`
      }
      for (const chip of chips) {
        if (!draft.includes(chip.url)) appendBlock(quickLinkChipMarkdown(chip.kind, chip.url))
      }
      let presetsStore
      let currentPresets
      try {
        const currentMode = getComposerModeStore().getMode(sessionId)
        if (currentMode === 'marketing') {
          presetsStore = getCreativePresetsStore()
          currentPresets = presetsStore.getSnapshot(sessionId)
          if (currentPresets && (currentPresets.format || currentPresets.hook || currentPresets.style)) {
            // Append directives without serializing the user's native references again.
            const directives = compileCreativePrompt({ ...currentPresets, userQuery: '', language: 'zh-CN' })
            if (!draft.includes(directives)) appendBlock(directives)
          } else currentPresets = null
        }
      } catch (err) {
        console.error('[CreativePresets] Failed to compile prompt:', err)
        setNotice('unavailable')
        return false
      }
      const consume = () => {
        let changed = false
        for (const chip of chips) {
          // Do not remove a chip edited while the public mutation was pending.
          if (scope?.contains(chip.node) && chip.node.querySelector('input')?.value?.trim() === chip.url) {
            chip.node.remove()
            changed = true
          }
        }
        if (changed) notifyQuickLinkChipChange()
        if (currentPresets && presetsStore.getSnapshot(sessionId) === currentPresets) presetsStore.clearPresets(sessionId)
      }
      if (draft !== value.draft) {
        const operation = {
          sessionId, draft, before: value.draft, revision: value.draftRev,
          occurrences: JSON.stringify(value.occurrences || []), accepted: false, consume, resumeSubmit,
          revisionBound: typeof live.current.insertText === 'function' && Number.isSafeInteger(value.draftRev),
        }
        pending.current = operation
        try {
          if (typeof live.current.insertText === 'function') {
            const end = value.phase === 'plain'
              ? detectOffset({ ...value, occurrences: value.occurrences || [] }, value.draft.length)
              : null
            operation.accepted = end !== null && live.current.insertText(draft.slice(value.draft.length), {
              start: end, end, draftRev: value.draftRev,
            }) === true
          } else if (!value.occurrences?.length && typeof actions?.setDraft === 'function') {
            // Older hosts can still submit plain live drafts, never flattened references.
            operation.accepted = actions.setDraft(draft) !== false
          }
        } catch {}
        if (!operation.accepted) {
          pending.current = null
          setNotice('unavailable')
        } else {
          operation.timer = setTimeout(() => {
            if (pending.current !== operation) return
            operation.unconfirmed = true
            operation.consume = null
            setNotice(operation.revisionBound ? 'unconfirmed' : 'legacyUnconfirmed')
          }, 2000)
          setNotice('waiting')
        }
        return false
      }
      consume()

      if (!draft.trim() && !attachments.length) return true

      // 附件上下文绝不写进用户草稿：它只该喂给模型，写进去就得靠事后擦 DOM 掩盖，
      // 而擦除只能清文本、清不掉承载图标的引用块，气泡里就会留下空行与孤立小图标。
      // 附件真源由宿主原生 `agent/pre-step` 注入，这里只把最新信封推给宿主。
      if (attachments.length > 0) pushViewportNow()

      // Native-only drafts need no reconciliation and pass through unchanged.
      setNotice(null)
      return true
    }
    const arm = () => {
      armedCountRef.current += 1
      try {
        const currentInput = live.current?.input
        const frozenClipTurn = clipComposer?.freezeForSubmit?.(sessionId, {
          draft: currentInput?.draft || '',
          occurrences: currentInput?.occurrences || [],
        })
        if (frozenClipTurn) pushViewportNow()
        const attList = attachmentStore.getSnapshot(sessionId)
        if (attList && attList.length > 0) {
          submittedAttachmentStore.record(sessionId, currentInput?.draft || '', attList)
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('omnimux:user-message-submitted', {
              detail: { sessionId, draft: currentInput?.draft || '' },
            }))
          }
        }
        getGlobalShadowContextStore().consume(sessionId)
      } catch {}
      attachmentAdmission.arm(sessionId, live.current.input.draft,
        attachmentStore.getSnapshot(sessionId))
    }
    const pointer = event => {
      if (!belongs(event.target) || !send(event.target)) return
      blockedPointerRef.current = !check()
      if (blockedPointerRef.current) stop(event)
    }
    const click = event => {
      if (!belongs(event.target) || !send(event.target)) return
      const blocked = blockedPointerRef.current
      blockedPointerRef.current = false
      if (blocked || !check()) stop(event)
      else arm()
    }
    const key = event => {
      if (!belongs(event.target) || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
      // 链接胶囊输入框里的回车归胶囊（确认粘贴的链接），既不进草稿也不触发发送。
      if (isQuickLinkChipTarget(event.target)) return
      if (!event.target.closest?.('[data-composer-input="true"]') && !send(event.target)) return
      if (doc.querySelector('[data-trigger-menu] [aria-activedescendant]')?.getAttribute('aria-activedescendant')) return
      if (!check()) stop(event)
      else arm()
    }
    // The guide's window capture validates URL edits before this document capture.
    doc.addEventListener('pointerdown', pointer, true)
    doc.addEventListener('click', click, true)
    doc.addEventListener('keydown', key, true)
    return () => {
      doc.removeEventListener('pointerdown', pointer, true)
      doc.removeEventListener('click', click, true)
      doc.removeEventListener('keydown', key, true)
    }
  }, [sessionId, attachmentStore, attachmentAdmission, clipComposer, getCurrentSessionId])
  return <div ref={anchor} style={notice ? undefined : { display: 'none' }}>{notice && <p role="status">{t(`attachments.submit.prepare.${notice}`)}</p>}</div>
}
