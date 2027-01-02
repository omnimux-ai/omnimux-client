/**
 * FAB & Immersive Workstation Companion:
 * Injects a squircle draggable FAB into the host page via Shadow DOM.
 * Expands into a 760px immersive workstation running panel/index.html?mode=float.
 *
 * It is also the transport the hover capsule uses to deliver a page media element
 * into the conversation: `openWorkstationWithMedia` expands the workstation,
 * posts `MEDIA_ATTACH_REQUEST`, and resolves only when the panel answers with a
 * `MEDIA_ATTACH_RESULT` receipt.
 */

import { getFullContext, detectPlatform } from './page-sensor.ts'
import { fillHostInput } from './dom-fill.ts'
import { fillFormFields } from './form-draft.ts'
import { sniffViewportMedia } from './media-sniffer.ts'
import { resolvePlatformAnchor } from '../platform/anchor.ts'
import { platformForHost } from '../platform/registry.ts'
import { BRIDGE_MESSAGE, CONTENT_MESSAGE_SOURCE, TIMING } from './media-hover/messages.ts'
import { BRAND_GHOST_PATH } from './media-hover/overlay-icons.ts'
import type { HoveredMedia } from './media-hover/types.ts'
import {
  FAB_VISIBILITY_DEFAULT,
  addFabHiddenHost,
  normalizeFabSiteHost,
  readFabHiddenHosts,
  readFabVisibilityMode,
  shouldShowFab,
  subscribeFabVisibility,
  type FabVisibilityMode,
} from '../fab-visibility.ts'
import {
  safeAddChromeListener,
  safeGetRuntimeUrl,
  safeInvokeSendResponse,
  safeSendRuntimeMessage,
} from '../shared/extension-context.ts'

/** A media-attach request awaiting the panel's receipt. */
interface PendingAttach {
  resolve: (ok: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * The FAB's own size in CSS px, mirroring `.omnimux-fab` in the shadow stylesheet.
 *
 * Declared rather than measured: the anchor layer needs the mark's height to turn
 * a `top` back into a `bottom`, and measuring a value this file's own stylesheet
 * already fixes only makes the result depend on when the measurement ran.
 */
const FAB_BOX_PX = 55

/** Per-page registry of attach requests; a fresh injection clears the old one. */
const HOST_SHELL = globalThis as typeof globalThis & {
  __dshBrowserMediaAttach?: Map<string, PendingAttach>
}

function pendingAttachMap(): Map<string, PendingAttach> {
  if (HOST_SHELL.__dshBrowserMediaAttach === undefined) HOST_SHELL.__dshBrowserMediaAttach = new Map()
  return HOST_SHELL.__dshBrowserMediaAttach
}

export function initFabCompanion(): void {
  // Only inject in top window
  if (window !== window.top) return

  // A replaceable content script disposes the previous instance before mounting.
  const hostGlobal = window as unknown as { __omnimux_fab_unsubscribe?: () => void }
  if (typeof hostGlobal.__omnimux_fab_unsubscribe === 'function') {
    try {
      hostGlobal.__omnimux_fab_unsubscribe()
    } catch (error) {
      console.debug('[omnimux-browser] previous fab unsubscribe skipped:', error)
    }
  }
  for (const stale of document.querySelectorAll('#omnimux-companion-root')) {
    stale.remove()
  }

  const resolvedPanelUrl = safeGetRuntimeUrl('panel/index.html?mode=float')
  if (resolvedPanelUrl === null) return
  const panelUrl: string = resolvedPanelUrl

  let panelOrigin = ''
  try {
    const parsedPanelUrl = new URL(panelUrl)
    panelOrigin = `${parsedPanelUrl.protocol}//${parsedPanelUrl.host}`
  } catch (error) {
    console.debug('[omnimux-browser] invalid companion panelUrl:', error)
    return
  }

  let disposed = false
  let unsubscribeFlag: () => void = () => {}
  let unsubscribe: () => void = () => {}

  const host = document.createElement('div')
  host.id = 'omnimux-companion-root'
  host.style.position = 'fixed'
  host.style.zIndex = '2147483647'
  host.style.top = '0'
  host.style.left = '0'
  host.style.width = '0'
  host.style.height = '0'
  host.style.overflow = 'visible'
  document.documentElement.appendChild(host)

  const shadow = host.attachShadow({ mode: 'open' })

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        --omnimux-motion-ease-out: cubic-bezier(0.16, 1, 0.3, 1);
        --omnimux-motion-ease-spatial: cubic-bezier(0.32, 0.72, 0, 1);
        --omnimux-motion-ease-exit: cubic-bezier(0.32, 0, 0.67, 0);
        --omnimux-motion-ease-linear: linear;
        --omnimux-motion-dur-press: 90ms;
        --omnimux-motion-dur-fast: 140ms;
        --omnimux-motion-dur-base: 200ms;
        --omnimux-motion-dur-sheet: 260ms;
        --omnimux-motion-press-scale: 0.96;
        --omnimux-motion-press-scale-subtle: 0.985;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", sans-serif;
      }

      /* Squircle micro-3D floating action button (FAB) aligned to X drawer column */
      .omnimux-fab {
        position: fixed;
        box-sizing: border-box;
        width: 55px;
        height: 55px;
        border-radius: 16px;
        background: rgba(0, 0, 0, 0.65);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgb(75, 78, 82);
        box-shadow: rgba(255, 255, 255, 0.2) 0px 0px 15px 0px, rgba(255, 255, 255, 0.15) 0px 0px 3px 1px;
        color: #e7e9ea;
        cursor: grab;
        display: flex;
        align-items: center;
        justify-content: center;
        user-select: none;
        touch-action: none;
        z-index: 2147483647;
        opacity: 1;
        transform: scale(1);
        transition: transform var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
                    opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
                    box-shadow var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
                    background-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
                    border-color var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
      }

      .omnimux-fab:hover {
        transform: scale(1.04);
        border-color: rgba(255, 255, 255, 0.45);
        box-shadow: rgba(255, 255, 255, 0.35) 0px 0px 20px 0px, rgba(255, 255, 255, 0.25) 0px 0px 4px 1px;
        background: rgba(15, 15, 18, 0.75);
      }

      .omnimux-fab:active {
        cursor: grabbing;
        transform: scale(var(--omnimux-motion-press-scale, 0.96));
      }

      .omnimux-fab.fab-hidden {
        opacity: 0;
        transform: scale(0.6);
        pointer-events: none;
        visibility: hidden;
      }

      .omnimux-fab svg.omnimux-fab-brand {
        width: 32px;
        height: 32px;
        fill: currentColor;
        pointer-events: none;
        display: block;
      }

      /* Opaque hover/focus dismiss trigger; zero backdrop-filter */
      .omnimux-fab-dismiss {
        position: absolute;
        top: -6px;
        right: -6px;
        width: 20px;
        height: 20px;
        padding: 0;
        border-radius: 999px;
        border: 1px solid #3f3f46;
        background: #18181b;
        color: #f4f4f5;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        opacity: 0;
        pointer-events: none;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
        transition: opacity var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)),
                    background-color var(--omnimux-motion-dur-fast, 140ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
      }

      .omnimux-fab-dismiss svg {
        width: 10px;
        height: 10px;
        pointer-events: none;
        display: block;
      }

      .omnimux-fab:hover .omnimux-fab-dismiss,
      .omnimux-fab:focus-within .omnimux-fab-dismiss,
      .omnimux-fab.menu-open .omnimux-fab-dismiss {
        opacity: 1;
        pointer-events: auto;
      }

      .omnimux-fab-dismiss:hover {
        background: #27272a;
      }

      .omnimux-fab-dismiss:focus-visible {
        outline: 2px solid #ffffff;
        outline-offset: 1px;
      }

      /* L2 opaque quick menu: never uses backdrop-filter */
      .omnimux-fab-quick-menu {
        position: fixed;
        box-sizing: border-box;
        min-width: 176px;
        max-width: min(240px, calc(100vw - 20px));
        padding: 5px;
        border-radius: 12px;
        border: 1px solid #2e2e32;
        background: #18181b;
        color: #f4f4f5;
        box-shadow: 0 14px 34px rgba(0, 0, 0, 0.65);
        display: flex;
        flex-direction: column;
        gap: 2px;
        z-index: 2147483647;
      }

      .omnimux-fab-quick-menu[hidden] {
        display: none;
      }

      .omnimux-fab-quick-menu-item {
        width: 100%;
        box-sizing: border-box;
        border: none;
        background: transparent;
        color: inherit;
        border-radius: 8px;
        padding: 8px 10px;
        text-align: left;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 2px;
        font-family: inherit;
        font-size: 12.5px;
        font-weight: 560;
        line-height: 1.3;
      }

      .omnimux-fab-quick-menu-item:hover,
      .omnimux-fab-quick-menu-item:focus-visible {
        background: #27272a;
        outline: none;
      }

      .omnimux-fab-quick-menu-sub {
        font-size: 11px;
        font-weight: 450;
        color: #a1a1aa;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      @media (prefers-color-scheme: light) {
        .omnimux-fab-dismiss {
          border-color: #d4d4d8;
          background: #ffffff;
          color: #18181b;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.14);
        }

        .omnimux-fab-dismiss:hover {
          background: #f3f4f6;
        }

        .omnimux-fab-dismiss:focus-visible {
          outline-color: #18181b;
        }

        .omnimux-fab-quick-menu {
          border-color: #e5e7eb;
          background: #ffffff;
          color: #111827;
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06);
        }

        .omnimux-fab-quick-menu-item:hover,
        .omnimux-fab-quick-menu-item:focus-visible {
          background: #f3f4f6;
        }

        .omnimux-fab-quick-menu-sub {
          color: #6b7280;
        }
      }

      /* YouMind-style compact workstation container (430px width) */
      .omnimux-workstation-container {
        position: fixed;
        top: 14px;
        right: 14px;
        bottom: 14px;
        width: min(430px, calc(100vw - 28px));
        height: calc(100vh - 28px);
        max-height: calc(100vh - 28px);
        border-radius: 18px;
        background: #0e0f14;
        border: 1px solid rgba(255, 255, 255, 0.1);
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.8);
        overflow: hidden;
        display: flex;
        flex-direction: column;
        z-index: 2147483646;
        opacity: 0;
        transform: translateX(40px) scale(0.98);
        pointer-events: none;
        transition: transform var(--omnimux-motion-dur-sheet, 260ms) var(--omnimux-motion-ease-spatial, cubic-bezier(0.32, 0.72, 0, 1)),
                    opacity var(--omnimux-motion-dur-base, 200ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
      }

      @media (prefers-color-scheme: light) {
        .omnimux-workstation-container {
          background: #ffffff;
          border: 1px solid rgba(0, 0, 0, 0.08);
          box-shadow: 0 20px 50px rgba(0, 0, 0, 0.12);
        }
      }

      .omnimux-workstation-container.expanded {
        opacity: 1;
        transform: translateX(0) scale(1);
        pointer-events: auto;
      }

      .omnimux-iframe {
        width: 100%;
        height: 100%;
        border: none;
        background: transparent;
        display: block;
      }

      @media (prefers-reduced-motion: reduce) {
        :host {
          --omnimux-motion-dur-press: 0ms;
          --omnimux-motion-dur-fast: 0ms;
          --omnimux-motion-dur-base: 0ms;
          --omnimux-motion-dur-sheet: 0ms;
          --omnimux-motion-press-scale: 1;
          --omnimux-motion-press-scale-subtle: 1;
        }

        .omnimux-fab,
        .omnimux-workstation-container {
          transition: none;
        }

        .omnimux-fab:hover,
        .omnimux-fab:active {
          transform: scale(1);
        }
      }
    </style>

    <div id="omnimux-fab-btn" class="omnimux-fab" title="OmniMux 浏览器助手（可拖拽移动，点击展开，右键隐藏）">
      <svg class="omnimux-fab-brand" viewBox="0 0 24 24" width="32" height="32" fill="currentColor" fill-rule="evenodd" aria-hidden="true" focusable="false">
        <path d="${BRAND_GHOST_PATH}"/>
      </svg>
      <button id="omnimux-fab-dismiss-btn" class="omnimux-fab-dismiss" type="button" aria-label="隐藏悬浮球" aria-haspopup="menu" aria-expanded="false">
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true" focusable="false">
          <path d="M3 3l6 6M9 3l-6 6"/>
        </svg>
      </button>
    </div>

    <div id="omnimux-fab-quick-menu" class="omnimux-fab-quick-menu" role="menu" hidden>
      <button id="omnimux-fab-hide-page" class="omnimux-fab-quick-menu-item" role="menuitem" type="button">
        <span id="omnimux-fab-hide-page-label">本次隐藏</span>
      </button>
      <button id="omnimux-fab-hide-site" class="omnimux-fab-quick-menu-item" role="menuitem" type="button">
        <span id="omnimux-fab-hide-site-label">在此网站隐藏</span>
        <span id="omnimux-fab-hide-site-host" class="omnimux-fab-quick-menu-sub"></span>
      </button>
    </div>

    <div id="omnimux-workstation" class="omnimux-workstation-container" role="dialog" aria-label="OmniMux 工作台">
      <iframe id="omnimux-panel-iframe" class="omnimux-iframe" src="about:blank" allow="clipboard-read; clipboard-write" allowtransparency="true"></iframe>
    </div>
  `

  const fab = shadow.getElementById('omnimux-fab-btn') as HTMLElement
  const dismissBtn = shadow.getElementById('omnimux-fab-dismiss-btn') as HTMLButtonElement
  const quickMenu = shadow.getElementById('omnimux-fab-quick-menu') as HTMLElement
  const hidePageBtn = shadow.getElementById('omnimux-fab-hide-page') as HTMLButtonElement
  const hidePageLabel = shadow.getElementById('omnimux-fab-hide-page-label') as HTMLElement
  const hideSiteBtn = shadow.getElementById('omnimux-fab-hide-site') as HTMLButtonElement
  const hideSiteLabel = shadow.getElementById('omnimux-fab-hide-site-label') as HTMLElement
  const hideSiteHost = shadow.getElementById('omnimux-fab-hide-site-host') as HTMLElement
  const workstation = shadow.getElementById('omnimux-workstation') as HTMLElement
  const iframe = shadow.getElementById('omnimux-panel-iframe') as HTMLIFrameElement

  let isExpanded = false
  let isQuickMenuOpen = false
  let currentManualLocale: unknown = undefined

  function resolveFabLocale(storedManual?: unknown): 'zh' | 'en' {
    if (storedManual === 'zh' || storedManual === 'en') return storedManual
    try {
      const uiLang = typeof chrome !== 'undefined' ? chrome.i18n?.getUILanguage?.() : undefined
      if (typeof uiLang === 'string' && uiLang.length > 0) {
        return uiLang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
      }
    } catch {
      // Ignore unavailable i18n API
    }
    const navLang = (typeof navigator !== 'undefined' ? (navigator.languages?.[0] || navigator.language) : '') || ''
    return navLang.toLowerCase().startsWith('zh') ? 'zh' : 'en'
  }

  function applyQuickMenuCopy(locale: 'zh' | 'en'): void {
    const isEn = locale === 'en'
    fab.title = isEn
      ? 'OmniMux Browser Assistant (drag to move, click to open, right-click to hide)'
      : 'OmniMux 浏览器助手（可拖拽移动，点击展开，右键隐藏）'
    dismissBtn.setAttribute('aria-label', isEn ? 'Hide floating ball' : '隐藏悬浮球')
    hidePageLabel.textContent = isEn ? 'Hide for now' : '本次隐藏'
    hideSiteLabel.textContent = isEn ? 'Hide on this site' : '在此网站隐藏'
    const normalizedHost = normalizeFabSiteHost(window.location.hostname)
    hideSiteHost.textContent = normalizedHost
    hideSiteBtn.hidden = normalizedHost === ''
  }

  applyQuickMenuCopy(resolveFabLocale())
  void (async () => {
    try {
      const local = typeof chrome !== 'undefined' ? chrome.storage?.local : undefined
      if (local) {
        const stored = await local.get('omnimux_manual_locale')
        currentManualLocale = (stored as Record<string, unknown>)?.omnimux_manual_locale
        applyQuickMenuCopy(resolveFabLocale(currentManualLocale))
      }
    } catch {
      // Ignore locale storage errors
    }
  })()

  function closeQuickMenu(): void {
    if (!isQuickMenuOpen) return
    isQuickMenuOpen = false
    quickMenu.hidden = true
    fab.classList.remove('menu-open')
    dismissBtn.setAttribute('aria-expanded', 'false')
  }

  function positionQuickMenu(): void {
    const fabRect = fab.getBoundingClientRect()
    const viewportWidth = document.documentElement?.clientWidth || window.innerWidth
    const viewportHeight = window.innerHeight
    const menuWidth = quickMenu.offsetWidth || 180
    const menuHeight = quickMenu.offsetHeight || 88
    const margin = 10
    const gap = 8

    let left = fabRect.right - menuWidth
    left = Math.max(margin, Math.min(viewportWidth - menuWidth - margin, left))

    let top = fabRect.top - gap - menuHeight
    if (top < margin) {
      top = Math.min(viewportHeight - menuHeight - margin, fabRect.bottom + gap)
    }
    top = Math.max(margin, top)

    quickMenu.style.left = `${left}px`
    quickMenu.style.top = `${top}px`
    quickMenu.style.right = 'auto'
    quickMenu.style.bottom = 'auto'
  }

  function openQuickMenu(): void {
    if (disposed || fab.style.display === 'none') return
    applyQuickMenuCopy(resolveFabLocale(currentManualLocale))
    isQuickMenuOpen = true
    quickMenu.hidden = false
    fab.classList.add('menu-open')
    dismissBtn.setAttribute('aria-expanded', 'true')
    positionQuickMenu()
  }

  function isDocumentFullscreen(): boolean {
    const doc = document as Document & { webkitFullscreenElement?: Element | null }
    return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement)
  }

  /**
   * Visibility state for the floating ball itself.
   *
   * Hiding the ball never tears down the workstation or the message listener:
   * hover-capsule attach and native side-panel context extraction still work on
   * every website.
   */
  let fabMode: FabVisibilityMode = FAB_VISIBILITY_DEFAULT
  let hiddenHosts: string[] = []
  let hiddenThisPage = false
  let isFullscreen = isDocumentFullscreen()
  let modeEpoch = 0
  let hiddenHostsEpoch = 0

  function applyFabVisibility(): void {
    const visible = shouldShowFab({
      mode: fabMode,
      hostname: window.location.hostname,
      hiddenHosts,
      hiddenThisPage,
      isFullscreen,
    })
    fab.style.display = visible ? '' : 'none'
    if (!visible) closeQuickMenu()
  }

  applyFabVisibility()

  // Initial reads never consult host-page localStorage and never overwrite newer
  // updates arriving from user clicks or live storage/message events.
  const initialModeEpoch = modeEpoch
  void readFabVisibilityMode({ mirror: false }).then((mode) => {
    if (disposed || modeEpoch !== initialModeEpoch) return
    fabMode = mode
    applyFabVisibility()
  })
  const initialHostsEpoch = hiddenHostsEpoch
  void readFabHiddenHosts({ mirror: false }).then((hosts) => {
    if (disposed || hiddenHostsEpoch !== initialHostsEpoch) return
    hiddenHosts = hosts
    applyFabVisibility()
  })

  const unsubscribeLocale = safeAddChromeListener(
    () => (typeof chrome !== 'undefined' && chrome !== null ? chrome.storage?.onChanged : undefined),
    (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local') return
      if (changes.omnimux_manual_locale !== undefined) {
        currentManualLocale = changes.omnimux_manual_locale.newValue
        applyQuickMenuCopy(resolveFabLocale(currentManualLocale))
      }
    },
  )

  const handleFullscreenChange = () => {
    isFullscreen = isDocumentFullscreen()
    applyFabVisibility()
  }
  document.addEventListener('fullscreenchange', handleFullscreenChange)
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange)

  // Load saved position
  const savedPos = (() => {
    try {
      const raw = localStorage.getItem('omnimux_fab_pos_v2')
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  })()

  // 默认位置由平台锚点层决定：X 上对齐 Grok / Chat 抽屉成列，其余平台落在右下角。
  // 推特浮标基准：Chat (bottom 12px, right 20px, 55x55), Grok (bottom 79px, right 20px, 55x55), 间距 12px
  // OmniMux 位于 Grok 正上方 12px：bottom = 79 + 55 + 12 = 146px，right = 20px
  function computeDefaultPosition(): { x: number; y: number } {
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    // 标记自己的尺寸走常量，不去量：锚点层需要它把 top 语义换算成 bottom，
    // 而它就是 `.omnimux-fab` 声明的那 55px —— 量一个由自己样式决定的定值，
    // 只会让位置随测量方式（布局未完成、被宿主页面缩放）漂移。
    const placement = resolvePlatformAnchor(
      platformForHost(window.location.hostname),
      'brand',
      document,
      viewport,
      { box: FAB_BOX_PX },
    )
    return {
      x: placement.left,
      y: viewport.height - placement.bottom - FAB_BOX_PX,
    }
  }

  const defaultPos = computeDefaultPosition()
  let currentX = defaultPos.x
  let currentY = defaultPos.y

  if (savedPos && typeof savedPos.x === 'number' && typeof savedPos.y === 'number') {
    currentX = Math.max(10, Math.min(window.innerWidth - 65, savedPos.x))
    currentY = Math.max(10, Math.min(window.innerHeight - 65, savedPos.y))
  }

  function applyFabPosition(x: number, y: number) {
    fab.style.left = `${x}px`
    fab.style.top = `${y}px`
    fab.style.right = 'auto'
    fab.style.bottom = 'auto'
  }

  applyFabPosition(currentX, currentY)

  let isFrameReady = false

  function isWorkstationFrameLoaded(): boolean {
    if (!iframe) return false
    const current = iframe.getAttribute('src') ?? ''
    return current === panelUrl && isFrameReady
  }

  function postToWorkstation(message: unknown): boolean {
    if (!iframe?.contentWindow || !isWorkstationFrameLoaded()) return false
    try {
      iframe.contentWindow.postMessage(message, panelOrigin)
      return true
    } catch {
      return false
    }
  }

  function ensureWorkstationFrame(): void {
    // Dock-to-side-panel may blank the iframe so only the native panel stays
    // live; a later FAB click has to put the float document back.
    if (!iframe) return
    if (isWorkstationFrameLoaded()) return
    try {
      iframe.src = panelUrl
    } catch {
      // Ignore
    }
  }

  function openWorkstation() {
    if (disposed || isExpanded) return
    closeQuickMenu()
    ensureWorkstationFrame()
    isExpanded = true
    fab.classList.add('fab-hidden')
    workstation.classList.add('expanded')
    if (isWorkstationFrameLoaded()) {
      syncContextToIframe()
    }
  }

  function collapseWorkstation() {
    if (!isExpanded) return
    isExpanded = false
    workstation.classList.remove('expanded')
    fab.classList.remove('fab-hidden')
  }

  /** Hide the float shell and optionally drop its live panel document. */
  function collapseWorkstationForDock(unload: boolean): void {
    collapseWorkstation()
    if (!unload || !iframe) return
    isFrameReady = false
    try {
      iframe.removeAttribute('src')
      iframe.src = 'about:blank'
    } catch {
      // Ignore
    }
  }

  function syncContextToIframe() {
    broadcastContextUpdate()
  }

  function broadcastContextUpdate() {
    if (disposed) return
    try {
      const context = getFullContext()
      const media = sniffViewportMedia()
      const payload = { ...context, media }

      // 1. 同步到浮动工作台 iframe（仅当工作台已装载真实地址且完成加载时才同步）
      postToWorkstation({
        source: 'omnimux-content-script',
        type: 'PAGE_CONTEXT_UPDATE',
        payload,
        timestamp: Date.now(),
      })

      // 2. 主动广播给 Chrome 原生侧边栏 / 扩展后台
      void safeSendRuntimeMessage(
        {
          action: 'PAGE_CONTEXT_UPDATE',
          payload,
        },
        { onInvalidated: () => { unsubscribe() } },
      )
    } catch (error) {
      console.debug('[omnimux-browser] broadcastContextUpdate skipped:', error)
    }
  }

  /**
   * Expands the workstation and hands it one page media element.
   *
   * Resolves `true` only when the panel confirms the attachment, so the caller
   * can fall back to the native side panel instead of claiming success.
   */
  function openWorkstationWithMedia(payload: HoveredMedia): Promise<boolean> {
    if (disposed) return Promise.resolve(false)
    openWorkstation()
    if (!iframe?.contentWindow) return Promise.resolve(false)

    const pending = pendingAttachMap()
    const previous = pending.get(payload.id)
    if (previous !== undefined) {
      clearTimeout(previous.timer)
      pending.delete(payload.id)
    }

    return new Promise((resolve) => {
      const failAttach = () => {
        clearTimeout(timer)
        pending.delete(payload.id)
        resolve(false)
      }
      const timer = setTimeout(() => {
        pending.delete(payload.id)
        resolve(false)
      }, TIMING.attachReceiptTimeout)
      pending.set(payload.id, { resolve, timer })
      void safeSendRuntimeMessage<{ grant?: unknown }>(
        { type: 'ISSUE_FLOAT_MEDIA_GRANT', payload },
        { onInvalidated: () => { unsubscribe() } },
      ).then((result) => {
        if (typeof result?.grant !== 'string') {
          failAttach()
          return
        }
        postToWorkstation({
          source: CONTENT_MESSAGE_SOURCE,
          type: BRIDGE_MESSAGE.mediaAttachRequest,
          grant: result.grant,
          timestamp: Date.now(),
        })
      })
    })
  }

  /** Whether the floating workstation is currently expanded. */
  function isWorkstationOpen(): boolean {
    return isExpanded
  }

  /** Resolves a waiting attach request when the panel reports the outcome. */
  function handleAttachResult(payload: unknown): void {
    if (typeof payload !== 'object' || payload === null) return
    const receipt = payload as { id?: unknown; ok?: unknown }
    if (typeof receipt.id !== 'string') return
    const pending = pendingAttachMap().get(receipt.id)
    if (pending === undefined) return
    pendingAttachMap().delete(receipt.id)
    clearTimeout(pending.timer)
    pending.resolve(receipt.ok === true)
  }

  // The hover capsule consumes this handle instead of keeping a second iframe
  // channel, so the workstation owns its own message contract in one place.
  const shell = globalThis as typeof globalThis & {
    __dshBrowserWorkstation?: {
      openWithMedia: (payload: HoveredMedia) => Promise<boolean>
      isOpen: () => boolean
    }
  }
  shell.__dshBrowserWorkstation = {
    openWithMedia: openWorkstationWithMedia,
    isOpen: isWorkstationOpen,
  }

  // Dismiss trigger and right-click quick menu
  const stopBubble = (e: Event) => {
    e.stopPropagation()
  }
  dismissBtn.addEventListener('pointerdown', stopBubble)
  dismissBtn.addEventListener('pointerup', stopBubble)
  dismissBtn.addEventListener('click', (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (isQuickMenuOpen) closeQuickMenu()
    else openQuickMenu()
  })

  fab.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault()
    openQuickMenu()
  })

  hidePageBtn.addEventListener('click', (e: MouseEvent) => {
    e.stopPropagation()
    hiddenThisPage = true
    closeQuickMenu()
    applyFabVisibility()
  })

  hideSiteBtn.addEventListener('click', (e: MouseEvent) => {
    e.stopPropagation()
    const hostName = normalizeFabSiteHost(window.location.hostname)
    hiddenHostsEpoch += 1
    if (hostName !== '' && !hiddenHosts.includes(hostName)) {
      hiddenHosts = [...hiddenHosts, hostName]
    }
    closeQuickMenu()
    applyFabVisibility()
    void addFabHiddenHost(window.location.hostname, { mirror: false })
  })

  const handleDocumentPointerDown = (e: Event) => {
    if (!isQuickMenuOpen) return
    const path = typeof e.composedPath === 'function' ? e.composedPath() : []
    if (path.includes(quickMenu) || path.includes(dismissBtn)) return
    closeQuickMenu()
  }
  document.addEventListener('pointerdown', handleDocumentPointerDown, true)

  const handleResize = () => {
    if (isQuickMenuOpen) closeQuickMenu()
  }
  window.addEventListener('resize', handleResize)

  // Free Dragging
  let isDragging = false
  let hasMoved = false
  let dragStartX = 0
  let dragStartY = 0
  let fabOriginX = 0
  let fabOriginY = 0

  fab.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return
    closeQuickMenu()
    isDragging = true
    hasMoved = false
    dragStartX = e.clientX
    dragStartY = e.clientY

    const rect = fab.getBoundingClientRect()
    fabOriginX = rect.left
    fabOriginY = rect.top

    fab.setPointerCapture(e.pointerId)
    e.preventDefault()
  })

  fab.addEventListener('pointermove', (e: PointerEvent) => {
    if (!isDragging) return
    const dx = e.clientX - dragStartX
    const dy = e.clientY - dragStartY

    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      hasMoved = true
    }

    let nextX = fabOriginX + dx
    let nextY = fabOriginY + dy

    nextX = Math.max(10, Math.min(window.innerWidth - 66, nextX))
    nextY = Math.max(10, Math.min(window.innerHeight - 66, nextY))

    applyFabPosition(nextX, nextY)
  })

  fab.addEventListener('pointerup', (e: PointerEvent) => {
    if (!isDragging) return
    isDragging = false
    try {
      fab.releasePointerCapture(e.pointerId)
    } catch {
      // Ignore
    }

    const rect = fab.getBoundingClientRect()
    currentX = rect.left
    currentY = rect.top

    try {
      localStorage.setItem('omnimux_fab_pos_v2', JSON.stringify({ x: currentX, y: currentY }))
    } catch {
      // Ignore
    }

    if (!hasMoved) {
      openWorkstation()
    }
  })

  // Press ESC to close quick menu first, otherwise collapse workstation
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && isQuickMenuOpen) {
      closeQuickMenu()
      return
    }
    if (e.key === 'Escape' && isExpanded) {
      collapseWorkstation()
    }
  }
  window.addEventListener('keydown', handleKeyDown)

  // Listen for messages from workstation iframe
  const handleMessage = async (e: MessageEvent) => {
    if (e.source !== iframe.contentWindow || e.origin !== panelOrigin) return
    if (!e.data || typeof e.data !== 'object') return
    const { type, text } = e.data

    if (type === 'COLLAPSE_WORKSTATION') {
      collapseWorkstationForDock(e.data?.unload === true)
      return
    }

    if (type === 'OMNIMUX_PANEL_ERROR') {
      console.error('[OmniMux-Workstation-Fatal]', e.data.error)
      return
    }

    if (type === 'GET_PAGE_CONTEXT') {
      syncContextToIframe()
      return
    }

    if (type === 'SNIFF_MEDIA_REQUEST') {
      const media = sniffViewportMedia()
      postToWorkstation({
        source: 'omnimux-content-script',
        type: 'MEDIA_SNIFFED_RESULT',
        payload: media,
      })
      return
    }

    if (type === BRIDGE_MESSAGE.mediaAttachResult) {
      handleAttachResult(e.data.payload)
      return
    }

    if (type === 'FILL_STRUCTURED_DRAFT') {
      const fields = e.data.fields || []
      const result = await fillFormFields(document, fields)
      postToWorkstation({
        source: 'omnimux-content-script',
        type: 'FILL_STRUCTURED_DRAFT_RESULT',
        requestId: e.data.requestId,
        payload: result,
      })
      return
    }

    if (type === 'FILL_HOST_DOM') {
      const platform = detectPlatform()
      const result = await fillHostInput(text || '', platform)
      postToWorkstation({
        source: 'omnimux-content-script',
        type: 'FILL_HOST_DOM_RESULT',
        requestId: e.data.requestId,
        payload: result,
      })
      return
    }
  }
  window.addEventListener('message', handleMessage)

  // 懒加载就绪侦听：首次动态载入真实插件地址后，若当前处于展开态，自动同步最新上下文
  const handleIframeLoad = () => {
    // 只有当 iframe 真正完成了扩展页面的加载时，才置位就绪标志
    if (iframe && (iframe.getAttribute('src') ?? '') === panelUrl) {
      isFrameReady = true
      if (isExpanded) {
        syncContextToIframe()
      }
    }
  }
  iframe.addEventListener('load', handleIframeLoad)

  // 实时感知算法：深度监听 SPA (Twitter/X, TikTok, etc.) 单页路由、标题及内容变动
  let lastTrackedUrl = window.location.href
  let lastTrackedTitle = document.title
  let lastKnownHero = ''
  let lastKnownMediaSummary = ''

  // 5. 监听 DOM 内容变化，针对 SPA (如 Twitter/X, TikTok, 知乎等) 异步渲染推文与图片的场景自动刷新上下文
  let domCheckTimer: ReturnType<typeof setTimeout> | null = null

  const checkContentUpdates = () => {
    if (disposed) return
    try {
      const context = getFullContext()
      const hero = context.heroImage || ''
      const media = sniffViewportMedia()
      const mediaSummary = media.map((m) => m.src).sort().join(';')
      if (hero !== lastKnownHero || mediaSummary !== lastKnownMediaSummary) {
        lastKnownHero = hero
        lastKnownMediaSummary = mediaSummary
        broadcastContextUpdate()
      }
    } catch (error) {
      console.debug('[omnimux-browser] checkContentUpdates skipped:', error)
    }
  }

  const throttledContentCheck = () => {
    if (disposed || domCheckTimer !== null) return
    domCheckTimer = setTimeout(() => {
      domCheckTimer = null
      checkContentUpdates()
    }, 350)
  }

  const checkAndNotifyPageChange = () => {
    if (disposed) return
    const currentUrl = window.location.href
    const currentTitle = document.title
    if (currentUrl !== lastTrackedUrl || currentTitle !== lastTrackedTitle) {
      lastTrackedUrl = currentUrl
      lastTrackedTitle = currentTitle
      lastKnownHero = ''
      lastKnownMediaSummary = ''
      broadcastContextUpdate()
      // SPA 路由跳转后正文通常异步渲染，调度阶段性重查
      setTimeout(checkContentUpdates, 500)
      setTimeout(checkContentUpdates, 1200)
      setTimeout(checkContentUpdates, 2500)
    }
  }

  // 1. 劫持 History API (pushState & replaceState)
  const originalPushState = history.pushState
  const wrappedPushState: typeof history.pushState = function (this: History, ...args) {
    originalPushState.apply(this, args)
    if (disposed) return
    setTimeout(checkAndNotifyPageChange, 80)
    setTimeout(checkAndNotifyPageChange, 300)
  }
  history.pushState = wrappedPushState

  const originalReplaceState = history.replaceState
  const wrappedReplaceState: typeof history.replaceState = function (this: History, ...args) {
    originalReplaceState.apply(this, args)
    if (disposed) return
    setTimeout(checkAndNotifyPageChange, 80)
    setTimeout(checkAndNotifyPageChange, 300)
  }
  history.replaceState = wrappedReplaceState

  // 2. 监听 popstate 与 hashchange
  const handlePopstate = () => {
    if (disposed) return
    setTimeout(checkAndNotifyPageChange, 80)
    setTimeout(checkAndNotifyPageChange, 300)
  }
  const handleHashchange = () => {
    if (disposed) return
    setTimeout(checkAndNotifyPageChange, 80)
  }
  window.addEventListener('popstate', handlePopstate)
  window.addEventListener('hashchange', handleHashchange)

  // 3. 监听 document.title 变化 (SPA 页面通常跳转后异步更新 title)
  let titleObs: MutationObserver | null = null
  const titleTag = document.querySelector('title')
  if (titleTag) {
    titleObs = new MutationObserver(() => checkAndNotifyPageChange())
    titleObs.observe(titleTag, { subtree: true, characterData: true, childList: true })
  }

  // 4. 定时轻量巡检兜底 (每 800ms 巡检一次 URL 与 Title 状态)
  const routePollTimer = setInterval(checkAndNotifyPageChange, 800)

  // 5. 正文 DOM 变更监听：推文、评论或卡片异步挂载时自动捕获媒体与最新上下文
  const contentObserver = new MutationObserver(throttledContentCheck)
  const targetRoot = document.querySelector('main') || document.body || document.documentElement
  contentObserver.observe(targetRoot, { childList: true, subtree: true })

  // 页面初次加载时调度阶段性重查（应对推特/X 0.5s ~ 2.5s 内的异步图片加载）
  setTimeout(checkContentUpdates, 600)
  setTimeout(checkContentUpdates, 1500)
  setTimeout(checkContentUpdates, 2800)

  let unsubscribeRuntimeMessage = () => {}

  // Unsubscribe and remove global event listeners
  unsubscribe = () => {
    if (disposed) return
    disposed = true
    window.removeEventListener('keydown', handleKeyDown)
    window.removeEventListener('message', handleMessage)
    window.removeEventListener('popstate', handlePopstate)
    window.removeEventListener('hashchange', handleHashchange)
    window.removeEventListener('resize', handleResize)
    document.removeEventListener('pointerdown', handleDocumentPointerDown, true)
    document.removeEventListener('fullscreenchange', handleFullscreenChange)
    document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
    iframe.removeEventListener('load', handleIframeLoad)
    clearInterval(routePollTimer)
    contentObserver.disconnect()
    titleObs?.disconnect()
    if (domCheckTimer !== null) {
      clearTimeout(domCheckTimer)
      domCheckTimer = null
    }
    if (history.pushState === wrappedPushState) history.pushState = originalPushState
    if (history.replaceState === wrappedReplaceState) history.replaceState = originalReplaceState
    unsubscribeFlag()
    unsubscribeLocale()
    unsubscribeRuntimeMessage()
  }
  ;(window as unknown as { __omnimux_fab_unsubscribe?: () => void }).__omnimux_fab_unsubscribe = unsubscribe

  // Also respond to runtime messages from native side panel
  const runtimeMessageListener = (
    request: { action?: unknown; payload?: { fields?: unknown; text?: unknown }; text?: unknown } | null | undefined,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ): true => {
    if (request?.action === 'FILL_STRUCTURED_DRAFT') {
      const fields = (request.payload?.fields || []) as Parameters<typeof fillFormFields>[1]
      void fillFormFields(document, fields).then((res) => safeInvokeSendResponse(sendResponse, res))
      return true
    }
    if (request?.action === 'FILL_HOST_DOM') {
      const textToFill = String((request.payload && request.payload.text) || request.text || '')
      const platform = detectPlatform()
      void fillHostInput(textToFill, platform).then((res) => safeInvokeSendResponse(sendResponse, res))
      return true
    }
    if (request?.action === 'EXTRACT_PAGE_CONTEXT' || request?.action === 'GET_PAGE_CONTEXT') {
      const ctx = getFullContext()
      const media = sniffViewportMedia()
      safeInvokeSendResponse(sendResponse, { ...ctx, media })
      return true
    }
    return true
  }

  unsubscribeRuntimeMessage = safeAddChromeListener(
    () => (typeof chrome !== 'undefined' && chrome !== null ? chrome.runtime?.onMessage : undefined),
    runtimeMessageListener,
    { onInvalidated: () => { unsubscribe() } },
  )

  // Register after runtimeMessageListener so existing tests targeting the first
  // runtime.onMessage listener continue to hit the companion message handler.
  unsubscribeFlag = subscribeFabVisibility((update) => {
    if (disposed) return
    if (update.mode !== undefined) {
      modeEpoch += 1
      fabMode = update.mode
    }
    if (update.hiddenHosts !== undefined) {
      hiddenHostsEpoch += 1
      hiddenHosts = update.hiddenHosts
    }
    applyFabVisibility()
  })
}
