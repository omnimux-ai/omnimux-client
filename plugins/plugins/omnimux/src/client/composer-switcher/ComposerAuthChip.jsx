import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { resolveAuthChipModel } from './catalog.js'
import { ChevronDownIcon, LoginIcon, SettingsSlidersIcon } from './icons.jsx'
import { openHostSettings } from './open-settings.js'
import { getGlobalComposerSwitcherStore } from './store.js'

const MENU_EDGE_MARGIN = 12
const MENU_GAP = 8
const MENU_WIDTH = 264

function computeAuthMenuStyle(anchorEl) {
  if (!anchorEl || typeof window === 'undefined') return undefined
  const rect = anchorEl.getBoundingClientRect()
  const vw = window.innerWidth || 1024
  const vh = window.innerHeight || 768
  if (vw < 480) {
    return {
      left: `${MENU_EDGE_MARGIN}px`,
      right: `${MENU_EDGE_MARGIN}px`,
      bottom: `${Math.max(MENU_EDGE_MARGIN, Math.round(vh - rect.top + MENU_GAP))}px`,
      width: 'auto',
    }
  }
  const width = Math.min(MENU_WIDTH, vw - MENU_EDGE_MARGIN * 2)
  let left = rect.right - width
  if (left < MENU_EDGE_MARGIN) left = MENU_EDGE_MARGIN
  return {
    left: `${Math.round(left)}px`,
    right: 'auto',
    bottom: `${Math.max(MENU_EDGE_MARGIN, Math.round(vh - rect.top + MENU_GAP))}px`,
    width: `${Math.round(width)}px`,
  }
}

/**
 * Bottom composer dock auth-method chip for `antigravity-cli`, `openai-codex`,
 * and `anthropic`. Returns `null` for all other providers so empty dock collapse
 * rules in `composer-compact.js` remain untouched.
 */
export function ComposerAuthChip({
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
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const [menuStyle, setMenuStyle] = useState(() => computeAuthMenuStyle(triggerRef.current))
  const hostPortal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : null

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
    if (!chip) return
    void store.load({ force: false })
  }, [chip, store])

  useLayoutEffect(() => {
    if (!open) return undefined
    const update = () => setMenuStyle(computeAuthMenuStyle(triggerRef.current))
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

  if (!chip) return null

  const onSelectMethod = (method) => {
    if (!method || method.disabled) return
    setOpen(false)
    if (method.action === 'login') {
      void store.launchAgentLogin(chip.agentId)
    } else if (method.action === 'import-auth') {
      void store.importAgentAuth(chip.agentId, { onCatalogRefresh: refreshCatalog })
    } else if (method.action === 'oauth') {
      void store.startAgentOAuth(chip.agentId, method.oauthMode)
    } else {
      openHostSettings()
    }
  }

  const menuNode = open ? (
    <div
      ref={menuRef}
      className="omx-cs-auth-menu"
      role="menu"
      aria-label={chip.title}
      data-omx-composer-auth-menu={chip.agentId}
      style={menuStyle}
    >
      <div className="omx-cs-auth-header">{chip.title}</div>
      <div className="omx-cs-auth-list">
        {chip.methods.map((method) => (
          <button
            key={method.id}
            type="button"
            role="menuitemradio"
            aria-checked={method.active}
            disabled={method.disabled}
            data-auth-method={method.id}
            className={method.active ? 'omx-cs-auth-row is-active' : 'omx-cs-auth-row'}
            onClick={() => onSelectMethod(method)}
          >
            <span className="omx-cs-auth-dot" aria-hidden="true" />
            <span className="omx-cs-auth-label">{method.label}</span>
            {method.badge ? <span className="omx-cs-auth-badge">{method.badge}</span> : null}
          </button>
        ))}
      </div>
      <div className="omx-cs-auth-divider" />
      <div className="omx-cs-auth-runtime">{chip.runtimeLabel}</div>
      <button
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
      <button
        ref={triggerRef}
        type="button"
        className="omx-cs-auth-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        data-omx-composer-auth-trigger={chip.agentId}
        onClick={() => {
          setOpen((prev) => {
            const next = !prev
            if (next) void store.load({ force: false })
            return next
          })
        }}
      >
        <LoginIcon size={13} />
        <span>{chip.activeLabel}</span>
        <ChevronDownIcon size={11} open={open} />
      </button>
      {menuNode
        ? (hostPortal
            ? hostPortal({ children: menuNode })
            : (typeof document !== 'undefined' && document.body ? createPortal(menuNode, document.body) : menuNode))
        : null}
    </div>
  )
}
