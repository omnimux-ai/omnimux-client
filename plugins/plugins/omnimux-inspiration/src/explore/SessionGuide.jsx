import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { STARTERS, STARTER_GROUPS, POPULAR_STARTERS } from './catalog.js'
import { isBlankConversation, selectStarter } from '@omnimux/client-shared/session-guide-state'
import { StarterIcon } from './StarterIcon.jsx'
import { PopularCardCover } from './PopularCardCover.jsx'
import { MarketingInsightModal } from './MarketingInsightModal.jsx'
import { UrlToVideoModal } from './UrlToVideoModal.jsx'
import { RecreateViralAdsModal } from './RecreateViralAdsModal.jsx'
import { BulkCreateAdsModal } from './BulkCreateAdsModal.jsx'
import { CreativePresetsModal } from '@omnimux/client-shared/presets'
import { ExploreTemplatesSection, attachCardToConversation, buildCardAttachmentPayload, removeCardFromConversation } from './templates/ExploreTemplatesSection.jsx'
import { LIBRARY_STAGE_PROMPT_EVENT, mergeLibraryPrompt, removeLibraryPrompt } from '@omnimux/client-shared/library-prompt'
import { useComposerDocking, ICON_CHEVRON_DOWN } from './useComposerDocking.js'
import { getRightSidebarCollapsedSnapshot, getSplitCompactSnapshot, subscribeSplitCompactLayout } from '@omnimux/client-shared/split-compact-layout'
import { publishActiveSkill, requestSkillAttach } from '@omnimux/client-shared/skill-event'
import { focusEditorElement } from '@omnimux/client-shared/focus-editor'

/** 没有 workbench 注入时的空订阅，保持 useSyncExternalStore 的引用稳定。 */
const NOOP_SUBSCRIBE = () => () => {}

function copyText(text) {
  const clip = typeof navigator !== 'undefined' ? navigator?.clipboard : null
  if (clip?.writeText) {
    clip.writeText(text).catch(() => {})
  }
}

function StarterCardButton({ card, selectedId, t, onChoose }) {
  return (
    <button key={card.id} type="button" data-starter-id={card.id} aria-pressed={selectedId === card.id} onClick={() => onChoose(card)} /* exempt-ui01: session starter card button */>
      <span className="omnimux-starter-icon">
        <StarterIcon icon={card.icon} />
      </span>
      <span className="omnimux-starter-label">{t(`guide.${card.id}.title`)}</span>
    </button>
  )
}

function StarterGroupSection({ group, starters, selectedId, t, onChoose }) {
  const matched = starters.filter((card) => card.group === group)
  return (
    <section className="omnimux-starter-group" data-starter-group={group} aria-label={t(`guide.${group}`)}>
      <h2>{t(`guide.${group}`)}</h2>
      <div className="omnimux-starter-cards">
        {matched.map((card) => (
          <StarterCardButton key={card.id} card={card} selectedId={selectedId} t={t} onChoose={onChoose} />
        ))}
      </div>
    </section>
  )
}

function StarterGroupList({ groups, starters, selectedId, t, onChoose }) {
  return (
    <div className="omnimux-starter-groups">
      {groups.map((group) => (
        <StarterGroupSection
          key={group}
          group={group}
          starters={starters}
          selectedId={selectedId}
          t={t}
          onChoose={onChoose}
        />
      ))}
    </div>
  )
}

function PopularStarterCard({ starter, t, onCardClick }) {
  return (
    <button key={starter.id} type="button" className="omnimux-popular-card" data-popular-starter-id={starter.id} onClick={() => onCardClick(starter)} /* exempt-ui01: popular starter card button */>
      <div className="omnimux-popular-cover">
        <PopularCardCover id={starter.id} />
      </div>
      <div className="omnimux-popular-footer">
        <span className="omnimux-popular-card-title">{t(`guide.popular.${starter.id}.title`)}</span>
      </div>
    </button>
  )
}

function PopularStarterGrid({ popularStarters, t, onCardClick }) {
  return (
    <section className="omnimux-popular-section" aria-label={t('guide.popular.title')}>
      <h2 className="omnimux-popular-title">{t('guide.popular.title')}</h2>
      <div className="omnimux-popular-grid">
        {popularStarters.map((starter) => (
          <PopularStarterCard key={starter.id} starter={starter} t={t} onCardClick={onCardClick} />
        ))}
      </div>
    </section>
  )
}

/** The owner hooks address the rendered session, including its first draft. */
export function SessionGuide(props) {
  const session = props.useSession((value) => value)
  const hasTargets = props.useConversation((value) => value.activeTargets.size > 0)
  // 内存里的 panelOpen 只看全局开关，不再要求 sessionId 相等：右侧打开技能/专家等
  // 全局 Tab 时 sessionId 未必等于本会话，相等判断会把分栏误判成全屏。
  const workbench = props.workbench
  const panelOpen = useSyncExternalStore(
    workbench?.subscribe ?? NOOP_SUBSCRIBE,
    () => workbench?.getSnapshot?.()?.state?.panelOpen === true,
    () => false
  )
  // 但内存 panelOpen 只会被「打开面板」单向写入：官方右栏被点掉后没有观察者把这次
  // 原生折叠写回 workbench state，残留的 panelOpen:true 会把完整引导永久挡在门外
  // （收起右栏后会话列已 1448px、镜像属性也已撤除，界面却只剩一个空输入框）。
  // DOM 一旦确证右栏已折叠就作废这条内存态 —— 内存态不得覆盖 DOM 实测。
  const rightbarCollapsed = useSyncExternalStore(
    subscribeSplitCompactLayout,
    getRightSidebarCollapsedSnapshot,
    () => false
  )
  // 内存状态会被 closePanel() 写成 false 而真实侧栏仍展开，所以再实测一次宿主布局：
  // 右侧侧栏展开 / 会话列被挤窄 / 输入框降到紧凑档，任一命中都只保留简洁对话模式。
  const splitCompact = useSyncExternalStore(
    subscribeSplitCompactLayout,
    getSplitCompactSnapshot,
    () => false
  )
  if (!isBlankConversation(session, hasTargets, props.sessionId)) return null
  const effectivePanelOpen = panelOpen && !rightbarCollapsed
  const isCompact = effectivePanelOpen || splitCompact
  return <BlankSessionGuide {...props} isCompact={isCompact} key={props.sessionId} />
}

function BlankSessionGuide({
  sessionId,
  useInput,
  inputActions,
  store,
  t,
  getCurrentSessionId,
  isCompact = false,
}) {
  const input = useInput((value) => value)
  const state = useSyncExternalStore(
    store.subscribe,
    () => store.get(sessionId),
    () => store.get(sessionId)
  )
  const [notice, setNotice] = useState(null)
  const [toastText, setToastText] = useState(null)
  const toastTimer = useRef(null)
  const [isInsightModalOpen, setIsInsightModalOpen] = useState(false)
  const [isUrlToVideoOpen, setIsUrlToVideoOpen] = useState(false)
  const [isRecreateModalOpen, setIsRecreateModalOpen] = useState(false)
  const [isBulkCreateAdsOpen, setIsBulkCreateAdsOpen] = useState(false)
  const [isCreativePresetsOpen, setIsCreativePresetsOpen] = useState(false)
  const guideRef = useRef(null)
  const live = useRef(null)
  const mounted = useRef(true)
  const applyDraftRef = useRef(null)
  live.current = { input, state }
  const isEn = typeof t === 'function' ? (t('locale') === 'en' || t('guide.locale') === 'en') : false

  const handleUndock = useCallback((item) => {
    // 收起/反悔只撤下当前卡片对应的附件，不能把用户此前选好的其他素材一起清空。
    removeCardFromConversation(item)
  }, [])

  const {
    dockedItem,
    placement,
    dock,
    holdScroll,
    undock,
    releaseDockedItem,
    isDocked,
  } = useComposerDocking({
    hostRef: guideRef,
    onUndock: handleUndock,
  })
  const hadDockedAttachmentRef = useRef(false)

  useEffect(() => {
    hadDockedAttachmentRef.current = false
    if (!dockedItem || typeof window === 'undefined') return undefined
    const attStore = window.__omnimuxAttachments
    if (!attStore || typeof attStore.getSnapshot !== 'function' || typeof attStore.subscribe !== 'function') {
      return undefined
    }
    const targetPayload = buildCardAttachmentPayload(dockedItem)
    const targetId = String(
      targetPayload?.entityId || dockedItem.id || dockedItem.entityId || dockedItem.template?.id || dockedItem.trending?.id || '',
    )
    if (!targetId) return undefined
    const matchesTarget = (att) => {
      if (!att || String(att.entityId || '') !== targetId) return false
      if (targetPayload?.sourcePlugin && att.sourcePlugin && targetPayload.sourcePlugin !== att.sourcePlugin) return false
      if (targetPayload?.kind && att.kind && targetPayload.kind !== att.kind) return false
      return true
    }
    const check = () => {
      const primaryRows = attStore.getSnapshot(sessionId) || []
      const defaultRows = sessionId && sessionId !== 'default' ? (attStore.getSnapshot('default') || []) : []
      const present = primaryRows.some(matchesTarget) || defaultRows.some(matchesTarget)
      if (present) {
        hadDockedAttachmentRef.current = true
      } else if (hadDockedAttachmentRef.current) {
        hadDockedAttachmentRef.current = false
        releaseDockedItem()
      }
    }
    check()
    const unsubs = [attStore.subscribe(sessionId, check)]
    if (sessionId && sessionId !== 'default') {
      unsubs.push(attStore.subscribe('default', check))
    }
    return () => {
      for (const off of unsubs) {
        if (typeof off === 'function') off()
      }
    }
  }, [dockedItem, sessionId, releaseDockedItem])

  const isSessionActive = () => {
    if (!mounted.current) return false
    if (!sessionId || sessionId === 'default') return false
    return getCurrentSessionId() === sessionId
  }
  live.current = { input, state, inputActions, isSessionActive }

  function focusEditor() {
    const root = guideRef.current?.closest('[data-omnimux-starter-host]') ||
      guideRef.current?.closest('[data-phase]') ||
      guideRef.current
    focusEditorElement(root, { preventScroll: true })
  }

  useEffect(() => {
    const onPrompt = (event) => {
      if (event?.defaultPrevented) return
      const detail = event.detail || {}
      if (detail.sessionId && detail.sessionId !== 'default' && detail.sessionId !== sessionId) return
      const prompt = String(detail.prompt || '')
      if (!prompt) return
      const currentInput = live.current?.input || {}
      // 与 AttachmentSubmitBridge 保持同一写保护：非 plain 相位或存在原生 occurrences 引用时
      // 严禁回退调用 setDraft，防止扁平化链接引用或污染执行中草稿。
      if ((currentInput.phase && currentInput.phase !== 'plain') || currentInput.occurrences?.length) {
        return
      }
      const currentDraft = String(currentInput.draft || '')
      const nextDraft = detail.mode === 'remove'
        ? removeLibraryPrompt(currentDraft, prompt)
        : mergeLibraryPrompt(currentDraft, prompt)
      if (nextDraft === currentDraft) {
        if (live.current?.isSessionActive?.() && live.current?.inputActions?.setDraft) {
          event.preventDefault?.()
          focusEditor()
        }
        return
      }
      const applied = applyDraftRef.current?.(nextDraft, {
        toastKey: null,
        restoreNotice: true,
      })
      if (applied) {
        event.preventDefault?.()
      }
    }
    window.addEventListener(LIBRARY_STAGE_PROMPT_EVENT, onPrompt)
    return () => {
      window.removeEventListener(LIBRARY_STAGE_PROMPT_EVENT, onPrompt)
    }
  }, [sessionId])

  useLayoutEffect(() => {
    mounted.current = true
    const root = guideRef.current?.closest('[data-phase]')
    root?.setAttribute('data-omnimux-starter-host', '')
    return () => {
      mounted.current = false
      root?.removeAttribute('data-omnimux-starter-host')
      clearTimeout(toastTimer.current)
    }
  }, [])

  function showToast(text) {
    setToastText(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => {
      if (mounted.current) setToastText(null)
    }, 2200)
  }

  function choose(card) {
    if (!isSessionActive() || input.phase !== 'plain' || !inputActions?.setDraft) {
      setNotice('unavailable')
      return
    }
    const result = selectStarter(live.current.state, live.current.input.draft, {
      id: card.id,
      prompt: t(`guide.${card.id}.prompt`),
    })
    if (result.status === 'unchanged') {
      focusEditor()
      return
    }
    try {
      inputActions.setDraft(result.draft)
      live.current = { ...live.current, state: result.state, input: { ...input, draft: result.draft } }
      store.set(sessionId, result.state)
      setNotice(null)
      focusEditor()
    } catch {
      setNotice('unavailable')
    }
  }

  function handlePopularClick(starter) {
    if (starter.id === 'marketing-insight') {
      setIsInsightModalOpen(true)
      return
    }
    if (starter.id === 'url-to-video') {
      setIsUrlToVideoOpen(true)
      return
    }
    if (starter.id === 'recreate-viral-ads') {
      setIsRecreateModalOpen(true)
      return
    }
    if (starter.id === 'bulk-create-ads') {
      setIsBulkCreateAdsOpen(true)
      return
    }
    if (starter.id === 'creative-presets') {
      setIsCreativePresetsOpen(true)
      return
    }
    showToast(t('guide.popular.placeholder-notice'))
  }

  /**
   * 把一段意图写入官方会话输入框（唯一副作用 = setDraft + 聚焦，从不代发）。
   *
   * 探索模板与爆款对标吸底输入框共用本函数，差异只在 toast 文案与
   * `restoreNotice`（用户手动操作时清掉上一轮的「输入框未就绪」提示）。
   * `toastKey` 可缺省：调用方已有更直接的界面证据（如附件缩略图、
   * 技能药丸）时不再叠一层弹窗。
   *
   * @param {string} prompt
   * @param {{ toastKey?: string | null, restoreNotice?: boolean, copy?: boolean }} options
   */
  function applyDraftToComposer(prompt, { toastKey = null, restoreNotice = false, copy = false }) {
    if (!isSessionActive() || !inputActions?.setDraft) {
      setNotice('unavailable')
      return false
    }
    try {
      inputActions.setDraft(prompt)
      live.current = { ...live.current, input: { ...input, draft: prompt } }
      if (copy) copyText(prompt)
      if (restoreNotice) setNotice(null)
      if (toastKey) showToast(t(toastKey))
      focusEditor()
      return true
    } catch {
      setNotice('unavailable')
      return false
    }
  }

  applyDraftRef.current = applyDraftToComposer

  function handleSubmitDraft(prompt, options = {}) {
    const attachments = Array.isArray(options?.attachments) ? options.attachments : []
    if (attachments.length > 0 && typeof window !== 'undefined') {
      const attStore = window.__omnimuxAttachments
      const activeSessionId = attStore?.getActiveSessionId?.() || sessionId
      for (const att of attachments) {
        if (!att?.url) continue
        const mime = String(att.mimeType || '')
        const kind = mime.startsWith('video/') ? 'video' : 'image'
        const payload = {
          id: att.id || `exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          entityId: att.id || att.url,
          kind,
          type: kind,
          sourcePlugin: 'omnimux-inspiration',
          title: att.name || '参考素材',
          name: att.name || '参考素材',
          filename: att.name || '参考素材',
          previewUrl: att.url,
          url: att.url,
          localPath: att.path,
          mimeType: mime || undefined,
          sizeBytes: typeof att.size === 'number' ? att.size : undefined,
        }
        if (attStore && typeof attStore.addAttachment === 'function') {
          attStore.addAttachment(activeSessionId, payload)
        } else {
          window.dispatchEvent?.(new CustomEvent('omnimux:add-to-conversation', { detail: payload }))
        }
      }
      window.dispatchEvent?.(new CustomEvent('omnimux:attachments:reveal', { detail: { sessionId: activeSessionId } }))
    }
    setIsInsightModalOpen(false)
    setIsUrlToVideoOpen(false)
    setIsRecreateModalOpen(false)
    setIsBulkCreateAdsOpen(false)
    setIsCreativePresetsOpen(false)
    applyDraftToComposer(prompt, {
      toastKey: attachments.length > 0 ? null : 'guide.insight.copied',
      copy: attachments.length === 0,
    })
  }

  /**
   * 6 大 Tab 栏卡片与输入框交互统一收敛中枢：
   * 无论来自爆款趋势、创意模板、技能、资产库、灵感库还是商品库：
   * 统一执行：
   * 1. 独占装载或重置附件 / 技能；
   * 2. 调度输入框坚决吸底停靠（docked），传递 force: true 杜绝跳顶；
   * 3. 延迟预填 Prompt，静默聚焦（preventScroll: true，消除跳顶）；
   * 4. 再次点击同张卡片统一反悔撤销。
   */
  const handleUnifiedCardApply = useCallback(({
    type = 'template',
    payload,
    prompt = '',
    cleanSlug = '',
    displayName = '',
    attachmentItem = null,
  }) => {
    if (!payload) return

    const store = typeof window !== 'undefined' ? window.__omnimuxAttachments : null

    // 吸底守卫只认「带 id 的真实卡片实体」，不认命令信封（{ template, prompt, title }）。
    // 素材类卡片交上来的正是信封，直接透传会让 dock() 拒收、再被当成「再次点击反悔」
    // 把草稿与卡槽一起抹掉——用户看到的就是点了没反应（#3812）。
    const dockEntity = [attachmentItem, payload.card, payload.template, payload.trending, payload]
      .find((candidate) => candidate && candidate.id)

    // 1. 如果是 Skill 技能：必须清空素材卡槽，不残留旧图
    if (type === 'skill') {
      store?.clear?.(sessionId)
    } else if (attachmentItem) {
      // 2. 如果是素材类卡片：将卡片挂载为附件上下文，并记录随卡片预填的提示词供移除同步
      attachCardToConversation(prompt ? { ...attachmentItem, autoPrompt: prompt } : attachmentItem)
    }

    // 3. 调度输入框停靠：显式传递 force: true 确保坚决吸底，不被误判为 inline
    const docked = dock(dockEntity, {
      force: true,
      onDocked: () => {
        if (type === 'skill' && cleanSlug) {
          requestSkillAttach({
            id: payload.id || '',
            slug: cleanSlug,
            skill: cleanSlug,
            name: displayName,
            title: displayName,
          })
        }
        applyDraftRef.current?.(prompt, {
          toastKey: null,
          restoreNotice: true,
          copy: false,
        })
      },
    })

    // 4. 反悔处理：再次点击同卡片只撤销当前卡片，保留其他已选素材
    if (!docked) {
      if (type === 'skill') {
        publishActiveSkill(null)
      }
      applyDraftRef.current?.('', { toastKey: null, restoreNotice: true })
      if (attachmentItem) {
        removeCardFromConversation(attachmentItem)
      }
    }
  }, [sessionId, dock])

  /**
   * 模板/应用类型复刻：如果为 AI 应用，直接直通；如果是常规模板则吸底就位后延迟预填 Prompt（零弹窗、零跳动）
   */
  function handleExploreTemplateApply(payload) {
    if (payload?.appId) {
      return
    }
    if (!payload?.prompt) return
    const template = payload.template || payload
    handleUnifiedCardApply({
      type: 'template',
      payload,
      prompt: payload.prompt,
      attachmentItem: payload.card || template,
    })
  }

  /**
   * TikTok 热门复刻：挂载灵感文件附件上下文，吸底就位后延迟预填对标 Prompt（零弹窗、零跳动）
   */
  function handleExploreTrendingApply(payload) {
    if (!payload) return
    const id = payload.id || ''
    const title = payload.title || '热门视频'
    const breakdown = payload.breakdown ? `，分镜拆解：${payload.breakdown}` : ''
    const prompt = `请基于灵感文件 #${id}（${title}${breakdown}），为我的产品对标还原其黄金节奏与分镜镜头。`

    handleUnifiedCardApply({
      type: 'trending',
      payload,
      prompt,
      attachmentItem: {
        lane: 'trending',
        trending: payload,
        raw: payload,
        title,
      },
    })
  }

  /**
   * 选用技能：名称只出现在技能按钮旁的标签上，输入框只预填一句说明请求，
   * 不再写入斜杠指令。再次点击同一张卡片时连同标签一起撤下。
   */
  function handleExploreSkillApply(payload) {
    if (!payload) return
    const rawSlug = payload.skill || payload.slug || payload.item?.skill || payload.item?.slug || (typeof payload.id === 'string' ? payload.id.replace(/^sk-omx-/, '') : '') || ''
    const cleanSlug = rawSlug.replace(/^\/+/, '').trim()
    const displayName = payload.title || payload.item?.title || payload.name || cleanSlug
    const prompt = isEn
      ? 'Please explain the best way to use this skill.'
      : '为我解释下这个技能的最佳使用方式。'

    handleUnifiedCardApply({
      type: 'skill',
      payload,
      prompt,
      cleanSlug,
      displayName,
    })
  }

  return (
    <section
      ref={guideRef}
      className={`omnimux-starter-guide${isCompact ? ' is-compact' : ''}`}
      data-omnimux-starter-guide=""
      data-compact={isCompact ? 'true' : undefined}
      data-session-id={sessionId}
      aria-label={t('guide.title')}
    >
      {notice && (
        <div className="omnimux-starter-notice" role="status">
          {t(`guide.${notice}`)}
          {notice === 'unavailable' && (
            <button type="button" onClick={() => { setNotice(null); focusEditor() }} /* exempt-ui01: session starter button */>
              {t('guide.retry')}
            </button>
          )}
        </div>
      )}

      {/* 仅在非紧凑态（全宽大屏）下渲染下方卡片流；分栏紧凑态下只保留简洁对话模式 */}
      {!isCompact && (
        <>
          {/* 第 2 层：Popular Ways to Get Started (4 Featured Cards) */}
          <PopularStarterGrid
            popularStarters={POPULAR_STARTERS}
            t={t}
            onCardClick={handlePopularClick}
          />

          {/* 探索模板核心专区（内含 Skills 与各分类单行货架） */}
          <ExploreTemplatesSection
            onApplyTemplate={handleExploreTemplateApply}
            onApplyTrending={handleExploreTrendingApply}
            onApplySkill={handleExploreSkillApply}
            onContentRebuild={holdScroll}
            t={t}
          />
        </>
      )}

      {/* 吸底时浮现的收起/归还按钮 */}
      {isDocked && (
        <button /* exempt-ui01: 归还原生输入框属于轻量文本动作，非标准控件位 */
          type="button"
          className="omnimux-trending-undock"
          onClick={undock}
          aria-label={typeof t === 'function' ? (t('trending.undock') || '收起') : '收起'}
        >
          <span className="omnimux-trending-undock-icon" aria-hidden="true">
            {ICON_CHEVRON_DOWN}
          </span>
          {typeof t === 'function' ? (t('trending.undock') || '收起') : '收起'}
        </button>
      )}

      {/* Centered Toast Feedback */}
      {toastText && (
        <div className="omnimux-toast-pill" role="status">
          <div className="omnimux-toast-icon">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </div>
          <span>{toastText}</span>
        </div>
      )}

      {/* Marketing Insight Modal */}
      <MarketingInsightModal
        isOpen={isInsightModalOpen}
        onClose={() => setIsInsightModalOpen(false)}
        t={t}
        onSubmitDraft={handleSubmitDraft}
      />

      {/* URL to Video Modal */}
      <UrlToVideoModal
        isOpen={isUrlToVideoOpen}
        onClose={() => setIsUrlToVideoOpen(false)}
        t={t}
        onSubmitDraft={handleSubmitDraft}
      />

      {/* Recreate Viral Ads Modal */}
      <RecreateViralAdsModal
        isOpen={isRecreateModalOpen}
        onClose={() => setIsRecreateModalOpen(false)}
        t={t}
        onSubmitDraft={handleSubmitDraft}
      />

      {/* Bulk Create Ads Modal */}
      <BulkCreateAdsModal
        isOpen={isBulkCreateAdsOpen}
        onClose={() => setIsBulkCreateAdsOpen(false)}
        t={t}
        onSubmitDraft={handleSubmitDraft}
      />

      {/* Creative Presets Modal */}
      <CreativePresetsModal
        isOpen={isCreativePresetsOpen}
        onClose={() => setIsCreativePresetsOpen(false)}
        t={t}
        onSubmitDraft={handleSubmitDraft}
      />
    </section>
  )
}
