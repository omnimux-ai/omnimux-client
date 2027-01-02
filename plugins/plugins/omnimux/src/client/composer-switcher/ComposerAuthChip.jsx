import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { computeComposerPopoverVertical, resolveComposerCard } from '@omnimux/client-shared/composer-geometry'
import { Button } from 'dsh-ui-kit'
import { formatAgentError } from '../agent-runtime-api.js'
import { openAuthUrl } from '../use-omnimux-auth.js'
import { resolveAuthChipModel } from './catalog.js'
import { ChevronDownIcon, LoginIcon, SettingsSlidersIcon } from './icons.jsx'
import { openHostSettings } from './open-settings.js'
import { getGlobalComposerSwitcherStore } from './store.js'

const MENU_EDGE_MARGIN = 12
const MENU_GAP = 8
const MENU_WIDTH = 264
const MENU_MAX_HEIGHT = 420
const MENU_MIN_HEIGHT = 120

function computeAuthMenuLayout(anchorEl) {
  if (!anchorEl || typeof window === 'undefined') return { style: undefined, placement: 'top' }
  const rect = anchorEl.getBoundingClientRect()
  const cardEl = resolveComposerCard(anchorEl)
  const cardRect = cardEl?.getBoundingClientRect?.() ?? null
  const belowAnchorBottom = cardRect && Number.isFinite(cardRect.bottom)
    ? Math.max(rect.bottom, cardRect.bottom)
    : rect.bottom
  const vw = window.innerWidth || 1024
  const verticalCalc = computeComposerPopoverVertical(cardEl || anchorEl, window, {
    gap: MENU_GAP,
    edgeMargin: MENU_EDGE_MARGIN,
    maxHeight: MENU_MAX_HEIGHT,
    minHeight: MENU_MIN_HEIGHT,
    aboveAnchorTop: rect.top,
    belowAnchorBottom,
  })
  const placement = verticalCalc?.placement || 'top'
  const vertical = verticalCalc
    ? (verticalCalc.top !== null
        ? { top: `${verticalCalc.top}px`, bottom: 'auto', maxHeight: `${verticalCalc.maxHeight}px` }
        : { top: 'auto', bottom: `${verticalCalc.bottom}px`, maxHeight: `${verticalCalc.maxHeight}px` })
    : { top: 'auto', bottom: `${MENU_EDGE_MARGIN}px`, maxHeight: `${MENU_MAX_HEIGHT}px` }
  if (vw < 480) {
    return {
      placement,
      style: {
        left: `${MENU_EDGE_MARGIN}px`,
        right: `${MENU_EDGE_MARGIN}px`,
        width: 'auto',
        ...vertical,
      },
    }
  }
  const width = Math.min(MENU_WIDTH, vw - MENU_EDGE_MARGIN * 2)
  let left = rect.right - width
  if (left < MENU_EDGE_MARGIN) left = MENU_EDGE_MARGIN
  if (left + width > vw - MENU_EDGE_MARGIN) left = vw - MENU_EDGE_MARGIN - width
  return {
    placement,
    style: {
      left: `${Math.round(left)}px`,
      right: 'auto',
      width: `${Math.round(width)}px`,
      ...vertical,
    },
  }
}

/**
 * Bottom composer dock auth-method chip for `antigravity-cli`, `openai-codex`,
 * and `anthropic`. Returns `null` when unavailable or for other providers so
 * empty dock collapse rules in `composer-compact.js` remain untouched.
 */
export function ComposerAuthChip({
  available = true,
  directory,
  refreshCatalog,
  t,
  useDocumentPortal,
  store: storeProp,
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
  const [open, setOpen] = useState(false)
  const [oauthInput, setOauthInput] = useState('')
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const prevAgentIdRef = useRef(null)
  const [menuLayout, setMenuLayout] = useState(() => computeAuthMenuLayout(triggerRef.current))
  // Always mount DSH's returned DocumentPortal component as JSX so its internal hooks live in its own fiber.
  const HostPortal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null

  const tr = useCallback((key, params, fallback) => {
    if (typeof t !== 'function') return fallback
    const val = t(key, params)
    return typeof val === 'string' && val && val !== key ? val : fallback
  }, [t])

  const chip = useMemo(
    () => resolveAuthChipModel({
      providerId: dirState.current?.provider,
      agents: extState.agents,
      byokConfig: extState.byokConfig,
      t: tr,
    }),
    [dirState.current?.provider, extState.agents, extState.byokConfig, tr],
  )

  useEffect(() => {
    if (!available || !chip) return
    void store.load({ force: false })
  }, [available, chip, store])

  useEffect(() => {
    const nextAgentId = chip?.agentId || null
    if (prevAgentIdRef.current !== null && prevAgentIdRef.current !== nextAgentId) {
      setOpen(false)
      setOauthInput('')
    }
    prevAgentIdRef.current = nextAgentId
    if ((!available || !chip) && open) setOpen(false)
  }, [available, chip, open])

  useLayoutEffect(() => {
    if (!open) return undefined
    const update = () => setMenuLayout(computeAuthMenuLayout(triggerRef.current))
    update()
    if (typeof window === 'undefined') return undefined
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined
    queueMicrotask(() => {
      const firstEnabled = menuRef.current?.querySelector?.('[role^="menuitem"]:not(:disabled)')
      firstEnabled?.focus?.({ preventScroll: true })
    })
    const onPointerDown = (event) => {
      if (event.target && event.target.isConnected === false) return
      const path = typeof event.composedPath === 'function' ? event.composedPath() : []
      if (triggerRef.current && (triggerRef.current.contains(event.target) || path.includes(triggerRef.current))) return
      if (menuRef.current && (menuRef.current.contains(event.target) || path.includes(menuRef.current))) return
      setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        queueMicrotask(() => { triggerRef.current?.focus?.() })
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!available || !chip) return null

  const busyActions = extState.busyActions || {}
  const oauthAttempt = extState.oauthByAgent?.[chip.agentId] || null
  const scopedError = extState.errorsByScope?.authChip || ''
  const scopedNotice = extState.noticesByScope?.authChip || ''
  const errorText = scopedError ? formatAgentError(tr, scopedError) : ''
  const noticeText = scopedNotice === 'terminal-login-launched'
    ? tr('composerSwitcher.notice.terminalLoginLaunched', undefined, '已在终端启动登录流程，完成后请点击刷新状态。')
    : scopedNotice

  const isMethodBusy = (method) => {
    if (method.action === 'login') return Boolean(busyActions[`login:${chip.agentId}`])
    if (method.action === 'import-auth') return Boolean(busyActions[`import:${chip.agentId}`])
    if (method.action === 'oauth') return Boolean(busyActions[`oauth:${chip.agentId}`])
    return false
  }

  const onSelectMethod = async (method) => {
    if (!method || method.disabled || isMethodBusy(method)) return
    store.clearFeedback('authChip')
    if (method.action === 'login') {
      await store.launchAgentLogin(chip.agentId, { scope: 'authChip' })
    } else if (method.action === 'import-auth') {
      const res = await store.importAgentAuth(chip.agentId, { scope: 'authChip', onCatalogRefresh: refreshCatalog })
      if (res?.ok) setOpen(false)
    } else if (method.action === 'oauth') {
      const res = await store.startAgentOAuth(chip.agentId, method.oauthMode, { scope: 'authChip', onCatalogRefresh: refreshCatalog })
      if (res?.ok && res?.status === 'authorized' && res?.connected === true) setOpen(false)
    } else {
      setOpen(false)
      openHostSettings()
    }
  }

  const onMenuKeyDown = (event) => {
    if (event.target?.tagName === 'INPUT') return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...(menuRef.current?.querySelectorAll?.('[role^="menuitem"]:not(:disabled)') || [])]
    if (items.length === 0) return
    event.preventDefault()
    const currentIdx = items.indexOf(document.activeElement)
    let nextIdx = 0
    if (event.key === 'ArrowDown') nextIdx = currentIdx >= 0 ? (currentIdx + 1) % items.length : 0
    else if (event.key === 'ArrowUp') nextIdx = currentIdx >= 0 ? (currentIdx - 1 + items.length) % items.length : items.length - 1
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = items.length - 1
    items[nextIdx]?.focus?.()
  }

  const menuNode = open ? (
    <div
      ref={menuRef}
      className="omx-cs-auth-menu"
      role="menu"
      aria-label={chip.title}
      data-omx-composer-auth-menu={chip.agentId}
      data-placement={menuLayout.placement}
      style={menuLayout.style}
      onKeyDown={onMenuKeyDown}
    >
      <div className="omx-cs-auth-header">{chip.title}</div>
      <div className="omx-cs-auth-list">
        {chip.methods.map((method) => (
          <button // exempt-ui01: 登录方式菜单项（role="menuitemradio"）
            key={method.id}
            type="button"
            role="menuitemradio"
            aria-checked={method.active}
            disabled={method.disabled || isMethodBusy(method)}
            data-auth-method={method.id}
            className={method.active ? 'omx-cs-auth-row is-active' : 'omx-cs-auth-row'}
            onClick={() => void onSelectMethod(method)}
          >
            <span className="omx-cs-auth-dot" aria-hidden="true" />
            <span className="omx-cs-auth-label">{method.label}</span>
            {isMethodBusy(method)
              ? <span className="omx-cs-auth-badge">{tr('composerSwitcher.action.working', undefined, '处理中…')}</span>
              : (method.badge ? <span className="omx-cs-auth-badge">{method.badge}</span> : null)}
          </button>
        ))}
      </div>
      {(errorText || noticeText || oauthAttempt) ? (
        <div className="omx-cs-auth-feedback">
          {errorText ? (
            <div className="omx-cs-auth-error" role="alert" data-omx-cs-auth-error="true">{errorText}</div>
          ) : null}
          {noticeText ? (
            <div className="omx-cs-notice" role="status" data-omx-cs-auth-notice="true">{noticeText}</div>
          ) : null}
          {oauthAttempt ? (
            <div className="omx-cs-oauth-card" data-omx-cs-auth-oauth={chip.agentId}>
              <div className="omx-cs-oauth-text">
                {oauthAttempt.notice?.message
                  || tr('composerSwitcher.oauth.waiting', undefined, '请在浏览器中完成授权，等待回调…')}
              </div>
              {oauthAttempt.notice?.code ? (
                <div className="omx-cs-oauth-code">
                  {tr('composerSwitcher.oauth.userCode', { code: oauthAttempt.notice.code }, `设备码：${oauthAttempt.notice.code}`)}
                </div>
              ) : null}
              {oauthAttempt.pendingPrompt ? (
                <div className="omx-cs-oauth-prompt">
                  <input
                    type={oauthAttempt.pendingPrompt.kind === 'secret' ? 'password' : 'text'}
                    autoComplete="off"
                    className="omx-cs-oauth-input"
                    value={oauthInput}
                    placeholder={oauthAttempt.pendingPrompt.placeholder || tr('composerSwitcher.oauth.submitPlaceholder', undefined, '粘贴授权码或回调内容')}
                    aria-label={oauthAttempt.pendingPrompt.message || tr('composerSwitcher.oauth.submitPlaceholder', undefined, '粘贴授权码或回调内容')}
                    onChange={(event) => setOauthInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && oauthInput.trim()) {
                        event.preventDefault()
                        const value = oauthInput
                        setOauthInput('')
                        void store.submitAgentOAuthPrompt(chip.agentId, value, { scope: 'authChip', onCatalogRefresh: refreshCatalog })
                      }
                    }}
                  />
                  <Button
                    variant="primary"
                    size="xs"
                    staticScale
                    className="omx-cs-btn omx-cs-btn-primary"
                    disabled={!oauthInput.trim() || Boolean(busyActions[`oauth-submit:${chip.agentId}`])}
                    onClick={() => {
                      const value = oauthInput
                      setOauthInput('')
                      void store.submitAgentOAuthPrompt(chip.agentId, value, { scope: 'authChip', onCatalogRefresh: refreshCatalog })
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
                {oauthAttempt.cancellable !== false ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    staticScale
                    className="omx-cs-btn omx-cs-btn-ghost"
                    disabled={Boolean(busyActions[`oauth-cancel:${chip.agentId}`])}
                    onClick={() => void store.cancelAgentOAuth(chip.agentId, { scope: 'authChip' })}
                  >
                    {tr('composerSwitcher.oauth.cancel', undefined, '取消授权')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="omx-cs-auth-divider" />
      <div className="omx-cs-auth-runtime">{chip.runtimeLabel}</div>
      <button // exempt-ui01: 登录方式菜单设置跳转项（role="menuitem"）
        type="button"
        role="menuitem"
        className="omx-cs-auth-settings"
        onClick={() => { setOpen(false); openHostSettings() }}
      >
        <SettingsSlidersIcon size={14} />
        <span>{tr('composerSwitcher.auth.settingsLink', undefined, '登录设置…')}</span>
      </button>
    </div>
  ) : null

  return (
    <div className="omx-cs-auth-dock" data-omx-composer-auth-chip="true">
      <button // exempt-ui01: 输入框底部登录方式入口触发胶囊
        ref={triggerRef}
        type="button"
        className="omx-cs-auth-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        data-omx-composer-auth-trigger={chip.agentId}
        onClick={() => {
          setOpen((prev) => {
            const next = !prev
            if (next) {
              store.clearFeedback('authChip')
              void store.load({ force: false })
            }
            return next
          })
        }}
      >
        <LoginIcon size={13} />
        <span>{chip.activeLabel}</span>
        <ChevronDownIcon size={11} open={open} />
      </button>
      {menuNode
        ? (HostPortal
            ? <HostPortal>{menuNode}</HostPortal>
            : (typeof document !== 'undefined' && document.body ? createPortal(menuNode, document.body) : menuNode))
        : null}
    </div>
  )
}
