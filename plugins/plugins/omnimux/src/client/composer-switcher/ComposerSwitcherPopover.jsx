import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button } from 'dsh-ui-kit'
import { formatAgentError } from '../agent-runtime-api.js'
import { openAuthUrl } from '../use-omnimux-auth.js'
import {
  buildAgentTabs,
  buildEffortChoices,
  filterTabModels,
  findSelectedModel,
  formatEffortLabel,
  tabForProvider,
} from './catalog.js'
import { EffortSlider } from './EffortSlider.jsx'
import { CheckIcon, RefreshIcon, SearchIcon, SwitcherBrandIcon } from './icons.jsx'
import { openHostSettings } from './open-settings.js'
import { getGlobalComposerSwitcherStore } from './store.js'

const POPOVER_MAX_WIDTH = 368
const POPOVER_EDGE_MARGIN = 12
const POPOVER_GAP = 8
const POPOVER_MAX_HEIGHT = 460
const POPOVER_MIN_HEIGHT = 120
const POPOVER_FLIP_THRESHOLD = 220

function computePopoverStyle(anchorEl) {
  if (!anchorEl || typeof window === 'undefined') return undefined
  const trigRect = anchorEl.getBoundingClientRect()
  const cardEl = typeof anchorEl.closest === 'function' ? anchorEl.closest('[data-composer-card]') : null
  const cardRect = cardEl ? cardEl.getBoundingClientRect() : trigRect
  const vw = window.innerWidth || 1024
  const vh = window.innerHeight || 768
  const availAbove = Math.floor(cardRect.top - POPOVER_EDGE_MARGIN - POPOVER_GAP)
  const availBelow = Math.floor(vh - cardRect.bottom - POPOVER_EDGE_MARGIN - POPOVER_GAP)
  let vertical
  if (availAbove >= POPOVER_FLIP_THRESHOLD || availAbove >= availBelow) {
    if (availAbove < POPOVER_MIN_HEIGHT && availBelow < POPOVER_MIN_HEIGHT) {
      vertical = {
        top: `${POPOVER_EDGE_MARGIN}px`,
        bottom: 'auto',
        maxHeight: `${Math.max(POPOVER_MIN_HEIGHT, vh - POPOVER_EDGE_MARGIN * 2)}px`,
      }
    } else {
      vertical = {
        top: 'auto',
        bottom: `${Math.max(POPOVER_EDGE_MARGIN, Math.round(vh - cardRect.top + POPOVER_GAP))}px`,
        maxHeight: `${Math.min(POPOVER_MAX_HEIGHT, Math.max(POPOVER_MIN_HEIGHT, availAbove))}px`,
      }
    }
  } else {
    vertical = {
      top: `${Math.max(POPOVER_EDGE_MARGIN, Math.round(cardRect.bottom + POPOVER_GAP))}px`,
      bottom: 'auto',
      maxHeight: `${Math.min(POPOVER_MAX_HEIGHT, Math.max(POPOVER_MIN_HEIGHT, availBelow))}px`,
    }
  }
  if (vw < 480) {
    return {
      left: `${POPOVER_EDGE_MARGIN}px`,
      right: `${POPOVER_EDGE_MARGIN}px`,
      width: 'auto',
      ...vertical,
    }
  }
  const width = Math.min(POPOVER_MAX_WIDTH, vw - POPOVER_EDGE_MARGIN * 2)
  let left = cardRect.right - width
  if (left < POPOVER_EDGE_MARGIN) left = POPOVER_EDGE_MARGIN
  if (left + width > vw - POPOVER_EDGE_MARGIN) left = vw - POPOVER_EDGE_MARGIN - width
  return {
    left: `${Math.round(left)}px`,
    right: 'auto',
    width: `${Math.round(width)}px`,
    ...vertical,
  }
}

/**
 * Portaled two-column multi-agent switcher popover with cross-channel search,
 * Codex/Claude CLI version gate, local agent setup and in-place OAuth progress,
 * staged mid-session cross-agent confirmation, and horizontal reasoning effort slider.
 */
export function ComposerSwitcherPopover({
  anchorRef,
  sessionId,
  directory,
  loadDirectory,
  selectModel,
  refreshCatalog,
  isBlank,
  locked = false,
  t,
  useDocumentPortal,
  store: storeProp,
  onClose,
}) {
  const store = storeProp || getGlobalComposerSwitcherStore()
  const dirState = useSyncExternalStore(
    (fn) => directory.subscribe(fn),
    () => directory.getSnapshot(),
  )
  const extState = useSyncExternalStore(
    (fn) => store.subscribe(fn),
    () => store.getSnapshot(),
  )
  const tr = useCallback((key, params, fallback) => {
    if (typeof t !== 'function') return fallback
    const val = t(key, params)
    return typeof val === 'string' && val && val !== key ? val : fallback
  }, [t])

  const popoverRef = useRef(null)
  const searchRef = useRef(null)
  const railRef = useRef(null)
  const prevSessionRef = useRef(sessionId)
  // Always mount DSH's returned DocumentPortal component as JSX so its internal hooks live in its own fiber.
  const HostPortal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null

  const tabs = useMemo(
    () => buildAgentTabs({ groups: dirState.groups, agents: extState.agents, byokConfig: extState.byokConfig, t: tr }),
    [dirState.groups, extState.agents, extState.byokConfig, tr],
  )
  const currentTabId = useMemo(
    () => tabForProvider(dirState.current?.provider),
    [dirState.current?.provider],
  )
  const [activeTabId, setActiveTabId] = useState(currentTabId)
  const [query, setQuery] = useState('')
  const [highlightedIdx, setHighlightedIdx] = useState(0)
  const [positionStyle, setPositionStyle] = useState(() => computePopoverStyle(anchorRef?.current))
  const [selectError, setSelectError] = useState('')
  const [oauthInput, setOauthInput] = useState('')

  const dismiss = useCallback((restoreFocus = false) => {
    store.clearStaged(sessionId)
    onClose?.(restoreFocus)
  }, [onClose, sessionId, store])

  useEffect(() => {
    if (prevSessionRef.current === sessionId) return
    prevSessionRef.current = sessionId
    setActiveTabId(currentTabId)
    setQuery('')
    setHighlightedIdx(0)
    setSelectError('')
    setOauthInput('')
  }, [sessionId, currentTabId])

  useEffect(() => {
    if (!tabs.some((tab) => tab.id === activeTabId)) {
      setActiveTabId(tabs[0]?.id || 'cloud')
    }
  }, [tabs, activeTabId])

  useEffect(() => {
    loadDirectory?.()
    void store.load({ force: false })
  }, [loadDirectory, store])

  useEffect(() => {
    queueMicrotask(() => { searchRef.current?.focus?.({ preventScroll: true }) })
  }, [])

  useEffect(() => {
    if (railRef.current) railRef.current.scrollTop = 0
  }, [activeTabId])

  const updatePosition = useCallback(() => {
    setPositionStyle(computePopoverStyle(anchorRef?.current))
  }, [anchorRef])

  useLayoutEffect(() => {
    updatePosition()
    if (typeof window === 'undefined') return undefined
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [updatePosition])

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const onPointerDown = (event) => {
      if (event.target && event.target.isConnected === false) return
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []
      if (anchorRef?.current && (anchorRef.current.contains(event.target) || path.includes(anchorRef.current))) return
      if (popoverRef.current && (popoverRef.current.contains(event.target) || path.includes(popoverRef.current))) return
      dismiss(false)
    }
    const onKeyDown = (event) => {
      if (event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        dismiss(true)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [anchorRef, dismiss])

  const filtered = useMemo(
    () => filterTabModels(tabs, activeTabId, query),
    [tabs, activeTabId, query],
  )
  const staged = sessionId ? extState.stagedBySession[sessionId] || null : null
  const selectedEntry = useMemo(
    () => findSelectedModel(tabs, dirState.current),
    [tabs, dirState.current],
  )

  useEffect(() => {
    if (!filtered.searching || filtered.models.length === 0) return
    const idx = Math.min(highlightedIdx, filtered.models.length - 1)
    const el = popoverRef.current?.querySelector?.(`#omx-cs-opt-${idx}`)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [filtered.searching, filtered.models.length, highlightedIdx])

  const sliderTarget = staged
    ? (() => {
        const match = tabs.flatMap((tab) => tab.models).find((m) => m.provider === staged.provider && m.id === staged.model)
        return match
          ? { provider: match.provider, model: match.id, reasoning: match.reasoning, effort: staged.reasoningEffort ?? match.reasoning?.defaultEffort, staged: true }
          : null
      })()
    : (selectedEntry
        ? {
            provider: selectedEntry.model.provider,
            model: selectedEntry.model.id,
            reasoning: selectedEntry.model.reasoning,
            effort: dirState.current?.reasoningEffort ?? selectedEntry.model.reasoning?.defaultEffort,
            staged: false,
          }
        : null)

  const effortChoices = useMemo(
    () => (sliderTarget ? buildEffortChoices(sliderTarget.provider, sliderTarget.reasoning, tr) : []),
    [sliderTarget, tr],
  )

  const busyActions = extState.busyActions || {}
  const activeTab = filtered.activeTab
  const activeTabBusy = Boolean(dirState.pending)
    || Boolean(activeTab && (busyActions[`models:${activeTab.id}`] || busyActions[`update:${activeTab.id}`] || busyActions[`import:${activeTab.id}`] || busyActions[`oauth:${activeTab.id}`] || busyActions[`oauth-submit:${activeTab.id}`] || busyActions[`oauth-cancel:${activeTab.id}`] || busyActions[`login:${activeTab.id}`] || busyActions[`connect:${activeTab.id}`]))
  const isBusyAny = Boolean(dirState.pending) || Object.keys(busyActions).length > 0

  const handleRefresh = useCallback(() => {
    setSelectError('')
    store.clearFeedback('popover')
    loadDirectory?.()
    if (filtered.activeTab?.isLocal) {
      void store.refreshAgentModels(filtered.activeTab.id, { scope: 'popover' })
    } else {
      void store.load({ force: true, cachedOnly: false })
    }
  }, [filtered.activeTab, loadDirectory, store])

  const commitModel = useCallback(async (model, { closeAfter = false } = {}) => {
    if (locked || !model) return
    setSelectError('')
    const isCurrent = dirState.current?.provider === model.provider && dirState.current?.model === model.id
    const blank = typeof isBlank === 'function' ? isBlank() : true
    const sameTab = tabForProvider(model.provider) === tabForProvider(dirState.current?.provider)

    if (!blank && dirState.current?.provider && !sameTab && !isCurrent) {
      const targetTab = tabs.find((tab) => tab.id === model.tabId)
      store.stageSwitch(sessionId, {
        provider: model.provider,
        model: model.id,
        name: model.name,
        tabId: model.tabId,
        tabName: targetTab?.name || model.providerName,
        isAcpStateless: Boolean(targetTab?.isAcpStateless),
        reasoningEffort: model.reasoning?.defaultEffort,
      })
      return
    }

    store.clearStaged(sessionId)
    const nextEffort = isCurrent
      ? (dirState.current?.reasoningEffort ?? model.reasoning?.defaultEffort)
      : model.reasoning?.defaultEffort
    const res = await selectModel({
      provider: model.provider,
      model: model.id,
      ...(nextEffort === undefined ? {} : { reasoningEffort: nextEffort }),
    })
    if (res && res.ok === false) {
      setSelectError(res.error?.message || tr('composerSwitcher.error.selectFailed', undefined, '切换失败，请重试'))
      return
    }
    if (closeAfter || isCurrent) onClose?.(true)
  }, [dirState.current, isBlank, locked, onClose, selectModel, sessionId, store, tabs, tr])

  const confirmStagedSwitch = useCallback(async () => {
    if (!staged || locked) return
    setSelectError('')
    const res = await selectModel({
      provider: staged.provider,
      model: staged.model,
      ...(staged.reasoningEffort === undefined ? {} : { reasoningEffort: staged.reasoningEffort }),
    })
    if (res && res.ok === false) {
      setSelectError(res.error?.message || tr('composerSwitcher.error.selectFailed', undefined, '切换失败，请重试'))
      return
    }
    store.clearStaged(sessionId)
    onClose?.(true)
  }, [locked, onClose, selectModel, sessionId, staged, store, tr])

  const handleEffortChange = useCallback(async (nextEffort) => {
    if (!sliderTarget || locked) return
    if (sliderTarget.staged && staged) {
      store.stageSwitch(sessionId, { ...staged, reasoningEffort: nextEffort })
      return
    }
    setSelectError('')
    const res = await selectModel({
      provider: sliderTarget.provider,
      model: sliderTarget.model,
      ...(nextEffort === undefined ? {} : { reasoningEffort: nextEffort }),
    })
    if (res && res.ok === false) {
      setSelectError(res.error?.message || tr('composerSwitcher.error.selectFailed', undefined, '切换失败，请重试'))
    }
  }, [locked, selectModel, sessionId, sliderTarget, staged, store, tr])

  const onSearchKeyDown = (event) => {
    if (event.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.models.length > 0) {
        setHighlightedIdx((idx) => (idx + 1) % filtered.models.length)
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.models.length > 0) {
        setHighlightedIdx((idx) => (idx - 1 + filtered.models.length) % filtered.models.length)
      }
    } else if (event.key === 'Enter' && filtered.models.length > 0) {
      event.preventDefault()
      const target = filtered.models[Math.min(highlightedIdx, filtered.models.length - 1)]
      void commitModel(target, { closeAfter: true })
    }
  }

  const onRailKeyDown = (event, currentIndex) => {
    if (tabs.length === 0) return
    let nextIndex = -1
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % tabs.length
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = tabs.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    const nextTab = tabs[nextIndex]
    setQuery('')
    setHighlightedIdx(0)
    setActiveTabId(nextTab.id)
    setSelectError('')
    store.clearFeedback('popover')
    queueMicrotask(() => {
      railRef.current?.querySelector?.(`[data-agent-tab="${nextTab.id}"]`)?.focus?.()
    })
  }

  const isUpdatingTab = (tabId) => (
    Boolean(busyActions[`update:${tabId}`]) || extState.updatingIds.includes(tabId)
  )

  const renderLocalSetup = (tab) => {
    const agent = tab.agent
    const installed = agent?.installed === true
    const authState = agent?.auth?.state || 'unknown'
    const importable = agent?.subscription?.cliImport?.importable === true
    const oauthMethods = Array.isArray(agent?.subscription?.oauthMethods) ? agent.subscription.oauthMethods : []
    const loginSupported = agent?.auth?.loginSupported === true
    const defaultModel = Array.isArray(agent?.cliModels) && agent.cliModels.length > 0
      ? agent.cliModels[0]
      : (Array.isArray(agent?.models) && agent.models.length > 0 ? agent.models[0] : '')
    const oauthAttempt = extState.oauthByAgent?.[tab.id] || null

    if (oauthAttempt) {
      const prompt = oauthAttempt.pendingPrompt
      return (
        <div className="omx-cs-setup" data-omx-cs-oauth={tab.id}>
          <div className="omx-cs-oauth-card">
            <div className="omx-cs-oauth-text">
              {oauthAttempt.notice?.message
                || tr('composerSwitcher.oauth.waiting', undefined, '请在浏览器中完成授权，等待回调…')}
            </div>
            {oauthAttempt.notice?.code ? (
              <div className="omx-cs-oauth-code" data-omx-cs-oauth-code="true">
                {tr('composerSwitcher.oauth.userCode', { code: oauthAttempt.notice.code }, `设备码：${oauthAttempt.notice.code}`)}
              </div>
            ) : null}
            {prompt ? (
              <div className="omx-cs-oauth-prompt">
                <input
                  type={prompt.kind === 'secret' ? 'password' : 'text'}
                  autoComplete="off"
                  className="omx-cs-oauth-input"
                  value={oauthInput}
                  placeholder={prompt.placeholder || tr('composerSwitcher.oauth.submitPlaceholder', undefined, '粘贴授权码或回调内容')}
                  aria-label={prompt.message || tr('composerSwitcher.oauth.submitPlaceholder', undefined, '粘贴授权码或回调内容')}
                  onChange={(event) => setOauthInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && oauthInput.trim()) {
                      event.preventDefault()
                      const value = oauthInput
                      setOauthInput('')
                      void store.submitAgentOAuthPrompt(tab.id, value, { scope: 'popover', onCatalogRefresh: refreshCatalog })
                    }
                  }}
                />
                <Button
                  variant="primary"
                  size="xs"
                  staticScale
                  className="omx-cs-btn omx-cs-btn-primary"
                  disabled={!oauthInput.trim() || Boolean(busyActions[`oauth-submit:${tab.id}`])}
                  onClick={() => {
                    const value = oauthInput
                    setOauthInput('')
                    void store.submitAgentOAuthPrompt(tab.id, value, { scope: 'popover', onCatalogRefresh: refreshCatalog })
                  }}
                >
                  {tr('composerSwitcher.oauth.submit', undefined, '提交')}
                </Button>
              </div>
            ) : null}
            <div className="omx-cs-oauth-actions">
              {oauthAttempt.notice?.url ? (
                <Button
                  variant="primary"
                  size="xs"
                  staticScale
                  className="omx-cs-btn omx-cs-btn-primary"
                  onClick={() => openAuthUrl(oauthAttempt.notice.url)}
                >
                  {tr('composerSwitcher.oauth.openUrl', undefined, '打开授权页')}
                </Button>
              ) : null}
              <Button
                variant="secondary"
                size="xs"
                staticScale
                className="omx-cs-btn"
                onClick={() => { dismiss(false); openHostSettings() }}
              >
                {tr('composerSwitcher.oauth.openSettings', undefined, '在设置中继续')}
              </Button>
              {oauthAttempt.cancellable !== false ? (
                <Button
                  variant="ghost"
                  size="xs"
                  staticScale
                  className="omx-cs-btn omx-cs-btn-ghost"
                  disabled={Boolean(busyActions[`oauth-cancel:${tab.id}`])}
                  onClick={() => void store.cancelAgentOAuth(tab.id, { scope: 'popover' })}
                >
                  {tr('composerSwitcher.oauth.cancel', undefined, '取消授权')}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      )
    }

    return (
      <div className="omx-cs-setup" data-omx-cs-setup={tab.id}>
        <div className="omx-cs-setup-title">
          {installed
            ? tr('composerSwitcher.setup.needsAuthTitle', { name: tab.name }, `${tab.name} 尚未连接`)
            : tr('composerSwitcher.setup.notInstalledTitle', { name: tab.name }, `未检测到 ${tab.name}`)}
        </div>
        <div className="omx-cs-setup-desc">
          {installed
            ? tr('composerSwitcher.setup.needsAuthDesc', undefined, '完成登录或导入凭据后，即可在这里选择模型。')
            : tr('composerSwitcher.setup.notInstalledDesc', undefined, '请先在本机安装对应 CLI，然后点击刷新状态。')}
        </div>
        <div className="omx-cs-setup-actions">
          {importable ? (
            <Button
              variant="primary"
              size="xs"
              staticScale
              className="omx-cs-btn omx-cs-btn-primary"
              disabled={Boolean(busyActions[`import:${tab.id}`])}
              onClick={() => void store.importAgentAuth(tab.id, { scope: 'popover', onCatalogRefresh: refreshCatalog })}
            >
              {busyActions[`import:${tab.id}`]
                ? tr('composerSwitcher.action.working', undefined, '处理中…')
                : tr('composerSwitcher.action.importLocal', undefined, '导入本地凭据')}
            </Button>
          ) : null}
          {oauthMethods.length > 0 ? (
            <Button
              variant="secondary"
              size="xs"
              staticScale
              className="omx-cs-btn"
              disabled={Boolean(busyActions[`oauth:${tab.id}`])}
              onClick={() => void store.startAgentOAuth(tab.id, oauthMethods[0], { scope: 'popover', onCatalogRefresh: refreshCatalog })}
            >
              {tr('composerSwitcher.action.oauthSignIn', undefined, '订阅登录')}
            </Button>
          ) : null}
          {installed && loginSupported ? (
            <Button
              variant="secondary"
              size="xs"
              staticScale
              className="omx-cs-btn"
              disabled={Boolean(busyActions[`login:${tab.id}`])}
              onClick={() => void store.launchAgentLogin(tab.id, { scope: 'popover' })}
            >
              {tr('composerSwitcher.action.terminalLogin', undefined, '终端登录')}
            </Button>
          ) : null}
          {installed && authState === 'signed-in' && defaultModel ? (
            <Button
              variant="primary"
              size="xs"
              staticScale
              className="omx-cs-btn omx-cs-btn-primary"
              disabled={Boolean(busyActions[`connect:${tab.id}`])}
              onClick={() => void store.connectAgent(tab.id, defaultModel, { scope: 'popover', onCatalogRefresh: refreshCatalog })}
            >
              {tr('composerSwitcher.action.enableNow', undefined, '立即启用')}
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="xs"
            staticScale
            className="omx-cs-btn"
            disabled={activeTabBusy}
            onClick={handleRefresh}
          >
            {tr('composerSwitcher.action.refresh', undefined, '刷新状态')}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            staticScale
            className="omx-cs-btn omx-cs-btn-ghost"
            onClick={() => { dismiss(false); openHostSettings() }}
          >
            {tr('composerSwitcher.action.openSettings', undefined, '打开设置')}
          </Button>
        </div>
      </div>
    )
  }

  const scopedError = extState.errorsByScope?.popover || ''
  const scopedNotice = extState.noticesByScope?.popover || ''
  const errorText = selectError
    || (scopedError ? formatAgentError(tr, scopedError) : '')
    || dirState.error
    || (extState.status === 'error' ? formatAgentError(tr, extState.error) : '')
  const noticeText = scopedNotice === 'terminal-login-launched'
    ? tr('composerSwitcher.notice.terminalLoginLaunched', undefined, '已在终端启动登录流程，完成后请点击刷新状态。')
    : scopedNotice

  const activeDescendant = filtered.searching && filtered.models.length > 0
    ? `omx-cs-opt-${Math.min(highlightedIdx, filtered.models.length - 1)}`
    : undefined

  const popoverNode = (
    <div
      ref={popoverRef}
      className="omx-cs-popover"
      role="dialog"
      aria-label={tr('composerSwitcher.dialogLabel', undefined, '选择智能体与模型')}
      data-omx-composer-switcher-popover="true"
      style={positionStyle}
    >
      <div className="omx-cs-search-row">
        <span className="omx-cs-search-icon"><SearchIcon size={14} /></span>
        <input
          ref={searchRef}
          type="text"
          className="omx-cs-search-input"
          value={query}
          aria-activedescendant={activeDescendant}
          placeholder={tr('composerSwitcher.searchPlaceholder', undefined, '搜索所有模型和智能体…')}
          onChange={(event) => { setQuery(event.target.value); setHighlightedIdx(0) }}
          onKeyDown={onSearchKeyDown}
        />
        <Button
          variant="ghost"
          size="xs"
          staticScale
          className="omx-cs-icon-btn"
          aria-label={tr('composerSwitcher.action.refresh', undefined, '刷新')}
          disabled={activeTabBusy}
          onClick={handleRefresh}
        >
          <RefreshIcon size={14} spinning={extState.status === 'loading' || Boolean(activeTab && busyActions[`models:${activeTab.id}`])} />
        </Button>
      </div>

      <div className="omx-cs-body">
        <div ref={railRef} className="omx-cs-rail" role="tablist" aria-label={tr('composerSwitcher.railLabel', undefined, '智能体渠道')}>
          {tabs.map((tab, idx) => {
            const active = !filtered.searching && tab.id === activeTab?.id
            return (
              <button // exempt-ui01: 左侧 46px 智能体图标轨 Tab 控件
                key={tab.id}
                type="button"
                role="tab"
                tabIndex={active ? 0 : -1}
                aria-selected={active}
                aria-label={tab.name}
                title={tab.name}
                data-agent-tab={tab.id}
                className={active ? 'omx-cs-rail-item is-active' : 'omx-cs-rail-item'}
                onKeyDown={(event) => onRailKeyDown(event, idx)}
                onClick={() => {
                  setQuery('')
                  setHighlightedIdx(0)
                  setActiveTabId(tab.id)
                  setSelectError('')
                  store.clearFeedback('popover')
                }}
              >
                <SwitcherBrandIcon id={tab.id} size={18} name={tab.name} />
                {tab.isConnected ? <span className="omx-cs-rail-dot" aria-hidden="true" /> : null}
              </button>
            )
          })}
        </div>

        <div className="omx-cs-pane" role="tabpanel">
          {!filtered.searching && staged ? (
            <div className="omx-cs-staged" data-omx-cs-staged="true">
              <div className="omx-cs-staged-title">
                {tr(
                  'composerSwitcher.staged.title',
                  { agent: staged.tabName, model: staged.name },
                  `切换到 ${staged.tabName} ${staged.name}`,
                )}
              </div>
              {staged.isAcpStateless ? (
                <div className="omx-cs-staged-note">
                  {tr(
                    'composerSwitcher.staged.acpCaveat',
                    undefined,
                    '该本地 CLI 当前仅支持纯文本单轮对话，不转发图片与工具调用。',
                  )}
                </div>
              ) : null}
              <div className="omx-cs-staged-actions">
                <Button
                  variant="primary"
                  size="xs"
                  staticScale
                  className="omx-cs-btn omx-cs-btn-primary"
                  disabled={isBusyAny}
                  onClick={() => void confirmStagedSwitch()}
                >
                  {tr('composerSwitcher.staged.confirm', undefined, '立即切换')}
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  staticScale
                  className="omx-cs-btn"
                  disabled={isBusyAny}
                  onClick={() => store.clearStaged(sessionId)}
                >
                  {tr('composerSwitcher.staged.cancel', undefined, '取消')}
                </Button>
              </div>
            </div>
          ) : null}

          {!filtered.searching && activeTab?.cliUpdatePrompt ? (
            <div className="omx-cs-update-bar" data-omx-cs-update-bar={activeTab.id}>
              <span className="omx-cs-update-text">
                {tr(
                  activeTab.id === 'codex'
                    ? 'composerSwitcher.update.requiresCodex'
                    : 'composerSwitcher.update.requiresClaude',
                  { version: activeTab.cliUpdatePrompt.requiredVersion },
                  activeTab.id === 'codex'
                    ? `需要 Codex CLI ${activeTab.cliUpdatePrompt.requiredVersion}+`
                    : `需要 Claude Code ${activeTab.cliUpdatePrompt.requiredVersion}+`,
                )}
              </span>
              <Button
                variant="secondary"
                size="xs"
                staticScale
                className="omx-cs-update-btn"
                disabled={isUpdatingTab(activeTab.id)}
                onClick={() => void store.runAgentUpdate(activeTab.id, { scope: 'popover', onCatalogRefresh: refreshCatalog })}
              >
                {isUpdatingTab(activeTab.id)
                  ? tr('composerSwitcher.update.updating', undefined, '更新中…')
                  : tr('composerSwitcher.update.action', undefined, '更新')}
              </Button>
            </div>
          ) : null}

          {noticeText ? (
            <div className="omx-cs-notice" role="status">{noticeText}</div>
          ) : null}

          {errorText ? (
            <div className="omx-cs-error" role="alert">
              <span className="omx-cs-error-text">{errorText}</span>
              <Button variant="secondary" size="xs" staticScale className="omx-cs-retry-btn" onClick={handleRefresh}>
                {tr('composerSwitcher.action.retry', undefined, '重试')}
              </Button>
            </div>
          ) : null}

          {filtered.lockedModels.map((lockedModel) => (
            <div
              key={`locked:${lockedModel.id}`}
              className="omx-cs-model-row is-locked"
              aria-disabled="true"
              data-locked-model={lockedModel.id}
            >
              <span className="omx-cs-model-name">{lockedModel.name}</span>
            </div>
          ))}

          {dirState.status === 'loading' && filtered.models.length === 0 ? (
            <div className="omx-cs-empty" role="status">
              {tr('composerSwitcher.loadingModels', undefined, '正在加载模型…')}
            </div>
          ) : filtered.models.length > 0 ? (
            <div className="omx-cs-model-list" role="listbox">
              {filtered.models.map((model, idx) => {
                const isSelected = dirState.current?.provider === model.provider && dirState.current?.model === model.id
                const isHighlighted = filtered.searching && idx === highlightedIdx
                return (
                  <button // exempt-ui01: 模型列表选项行（role="option"）
                    key={`${model.provider}:${model.id}`}
                    id={filtered.searching ? `omx-cs-opt-${idx}` : undefined}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-model-option={`${model.provider}:${model.id}`}
                    disabled={locked}
                    className={[
                      'omx-cs-model-row',
                      isSelected ? 'is-selected' : '',
                      isHighlighted ? 'is-highlighted' : '',
                    ].filter(Boolean).join(' ')}
                    onClick={() => void commitModel(model, { closeAfter: isSelected })}
                  >
                    <span className="omx-cs-model-copy">
                      <span className="omx-cs-model-name">{model.name}</span>
                      {filtered.searching ? (
                        <span className="omx-cs-model-meta">{model.tabName}</span>
                      ) : null}
                    </span>
                    {isSelected ? <span className="omx-cs-check"><CheckIcon size={14} /></span> : null}
                  </button>
                )
              })}
            </div>
          ) : !filtered.searching && activeTab?.isLocal ? (
            renderLocalSetup(activeTab)
          ) : (
            <div className="omx-cs-empty">
              {filtered.searching
                ? tr('composerSwitcher.emptySearch', undefined, '未找到匹配的模型或智能体')
                : tr('composerSwitcher.emptyModels', undefined, '暂无可用模型')}
            </div>
          )}
        </div>
      </div>

      <EffortSlider
        choices={effortChoices}
        activeEffort={sliderTarget?.effort}
        disabled={locked || isBusyAny || effortChoices.length <= 1}
        labelDefault={formatEffortLabel(undefined, '', tr)}
        ariaLabel={tr('composerSwitcher.effort.label', undefined, '推理强度')}
        onChange={(nextEffort) => void handleEffortChange(nextEffort)}
      />
    </div>
  )

  if (HostPortal) return <HostPortal>{popoverNode}</HostPortal>
  if (typeof document !== 'undefined' && document.body) {
    return createPortal(popoverNode, document.body)
  }
  return popoverNode
}
