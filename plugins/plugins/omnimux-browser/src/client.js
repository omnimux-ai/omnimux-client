/**
 * Browser half of `omnimux-browser`.
 *
 * When the host plugin is active, this client registers a General-settings row
 * showing live extension connection status and a collapsible manual bridge
 * address for Chrome extension setup.
 */
window.__ModuleLoader__.load({
  id: 'omnimux-browser',
  factory: (require) => {
    const module = { exports: {} }
    const React = require('react')

    const BRIDGE_PATH = '/ext/bridge'
    const BRIDGE_STATUS_PATH = '/ext/bridge-status'
    const BRIDGE_CONFIG_PATH = '/ext/bridge-config'
    const BRIDGE_PAIR_PENDING_PATH = '/ext/pair/pending'
    const BRIDGE_PAIR_APPROVE_PATH = '/ext/pair/approve'
    const BRIDGE_PAIR_CANCEL_PATH = '/ext/pair/cancel'
    const LOCALE_NS = 'bridge-browser'
    const STYLE_PATH = 'src/client/BridgeAddressRow.css'
    const STYLE_DOM_ID = 'omnimux-browser-bridge-address-style'
    const STYLE_TEXT = [
      '.dshBridgeAddressRow{border-bottom:1px solid var(--dsw-alias-border-l2);display:flex;flex-direction:column;gap:8px;padding:16px 0}',
      '.dshBridgeAddressHeader{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}',
      '.dshBridgeAddressTitleGroup{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}',
      '.dshBridgeAddressTitle{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:400;line-height:22px}',
      '.dshBridgeStatusBadge{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;font-size:12px;line-height:18px;font-weight:500}',
      '.dshBridgeStatusBadge.is-connected{background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary)}',
      '.dshBridgeStatusBadge.is-disconnected{background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-label)}',
      '.dshBridgeStatusBadge.is-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}',
      '.dshBridgeStatusBadge.is-loading{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-secondary)}',
      '.dshBridgeAddressActions{display:flex;align-items:center;gap:8px}',
      '.dshBridgeAdvToggle,.dshBridgeRetry,.dshBridgeAddressCopy{height:30px;padding:0 12px;border:none;border-radius:16px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.dshBridgeAdvToggle:hover,.dshBridgeRetry:hover,.dshBridgeAddressCopy:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshBridgeAddressCopy:disabled,.dshBridgeRetry:disabled{cursor:default;opacity:0.6}',
      '.dshBridgeAddressHelp{color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:400;line-height:18px;margin:0}',
      '.dshBridgeAddressErrorRow{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}',
      '.dshBridgeAddressErrorText{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;margin:0}',
      '.dshBridgeAddressBody{display:flex;align-items:center;gap:8px;min-width:0}',
      '.dshBridgeAddressValue{flex:1;min-width:0;margin:0;padding:8px 12px;border-radius:10px;background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:400 12px/18px ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;user-select:all;-webkit-user-select:all;overflow-x:auto;white-space:nowrap}',
      '.dshBridgeCopyFallback{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin:0}',
      '.dshBridgePairingOverlay{position:fixed;right:12px;bottom:16px;width:min(340px,calc(100vw - 24px));z-index:1200;box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:16px;border-radius:var(--dsw-radius-panel,28px);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-shadow-lv2)}',
      '.dshBridgePairingHeader{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.dshBridgePairingTitle{margin:0;font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.dshBridgePairingClose{width:24px;height:24px;padding:0;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:16px;line-height:1;cursor:pointer}',
      '.dshBridgePairingClose:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dshBridgePairingLabel{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      '.dshBridgePairingCode{margin:0;padding:10px 12px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);text-align:center;font:700 22px/28px ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;letter-spacing:0.2em;text-indent:0.2em}',
      '.dshBridgePairingHint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dshBridgePairingError{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}',
      '.dshBridgePairingStatus{margin:0;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:18px;font-weight:500}',
      '.dshBridgePairingActions{display:flex;gap:8px}',
      '.dshBridgePairingApprove,.dshBridgePairingCancel{flex:1;height:34px;padding:0 12px;border-radius:10px;font:inherit;font-size:13px;font-weight:500;cursor:pointer}',
      '.dshBridgePairingApprove{border:none;background:var(--dsw-alias-button-contrast-fill);color:var(--dsw-alias-label-primary-inverted)}',
      '.dshBridgePairingCancel{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary)}',
      '.dshBridgePairingCancel:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.dshBridgePairingApprove:disabled,.dshBridgePairingCancel:disabled{opacity:0.45;cursor:default}',
    ].join('')
    const inject = ['slots', 'locale']

    const dictionaries = {
      zh: {
        'bridgeAddress.title': '浏览器连接',
        'bridgeAddress.statusConnected': '已连接',
        'bridgeAddress.statusDisconnected': '未连接',
        'bridgeAddress.statusUnknown': '状态未知',
        'bridgeAddress.statusUnavailable': '状态获取失败',
        'bridgeAddress.statusChecking': '正在检查连接…',
        'bridgeAddress.advancedToggle': '高级连接地址',
        'bridgeAddress.help': '扩展会自动发现并配对；仅需手动连接时再复制此地址',
        'bridgeAddress.copy': '复制',
        'bridgeAddress.copied': '已复制',
        'bridgeAddress.copyFallback': '已选中地址，请按 Ctrl/⌘+C 复制',
        'bridgeAddress.loading': '正在读取…',
        'bridgeAddress.unavailable': '暂时无法读取连接状态',
        'bridgeAddress.retry': '重试',
        'pairingOverlay.title': '浏览器扩展请求连接',
        'pairingOverlay.label': '请在浏览器扩展中核对授权码',
        'pairingOverlay.hint': '核对一致后即授权此次请求',
        'pairingOverlay.approve': '确认授权',
        'pairingOverlay.cancel': '取消授权',
        'pairingOverlay.approved': '已授权',
        'pairingOverlay.cancelled': '已取消授权',
        'pairingOverlay.expired': '此配对请求已过期，请在浏览器扩展中重新发起',
        'pairingOverlay.failed': '请求失败，请检查 OmniMux 桌面端后重试',
        'pairingOverlay.dismiss': '关闭',
      },
      en: {
        'bridgeAddress.title': 'Browser extension',
        'bridgeAddress.statusConnected': 'Connected',
        'bridgeAddress.statusDisconnected': 'Disconnected',
        'bridgeAddress.statusUnknown': 'Status unknown',
        'bridgeAddress.statusUnavailable': 'Status unavailable',
        'bridgeAddress.statusChecking': 'Checking connection…',
        'bridgeAddress.advancedToggle': 'Advanced address',
        'bridgeAddress.help': 'The extension connects automatically; copy this address only for manual setup.',
        'bridgeAddress.copy': 'Copy',
        'bridgeAddress.copied': 'Copied',
        'bridgeAddress.copyFallback': 'Selected. Press Ctrl/⌘+C to copy',
        'bridgeAddress.loading': 'Loading…',
        'bridgeAddress.unavailable': 'Connection status unavailable',
        'bridgeAddress.retry': 'Retry',
        'pairingOverlay.title': 'Browser extension pairing',
        'pairingOverlay.label': 'Check the pairing code in the browser extension',
        'pairingOverlay.hint': 'Matching codes confirm you are authorizing this request',
        'pairingOverlay.approve': 'Authorize',
        'pairingOverlay.cancel': 'Cancel',
        'pairingOverlay.approved': 'Authorized',
        'pairingOverlay.cancelled': 'Authorization cancelled',
        'pairingOverlay.expired': 'This pairing request has expired. Start again from the browser extension.',
        'pairingOverlay.failed': 'Request failed. Check the OmniMux desktop app and try again.',
        'pairingOverlay.dismiss': 'Dismiss',
      },
    }

    function validBridgeWsUrl(raw) {
      if (typeof raw !== 'string') return ''
      const trimmed = raw.trim()
      if (!/^wss?:\/\/[^/?#]/i.test(trimmed)) return ''
      try {
        const parsed = new URL(trimmed)
        if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return ''
        if (!parsed.hostname || parsed.username || parsed.password) return ''
        return parsed.href
      } catch (err) {
        console.warn('[omnimux-browser] invalid bridge wsUrl:', err?.name || 'TypeError')
        return ''
      }
    }

    async function fetchBridgeStatus(location) {
      const response = await fetch(`${location.origin}${BRIDGE_STATUS_PATH}`, {
        credentials: 'same-origin',
        signal: AbortSignal.timeout(1_500),
      })
      if (!response.ok) {
        throw new Error(`HTTP ${String(response.status)}`)
      }
      const body = await response.json()
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new Error('Invalid bridge status payload')
      }
      if (body.connected !== undefined && typeof body.connected !== 'boolean') {
        throw new Error('Invalid bridge status connected flag')
      }
      let wsUrl = ''
      if (body.wsUrl !== undefined) {
        wsUrl = validBridgeWsUrl(body.wsUrl)
        if (wsUrl === '') throw new Error('Invalid bridge status wsUrl')
      }
      const connected = typeof body.connected === 'boolean' ? body.connected : null
      if (connected === null && wsUrl === '') {
        throw new Error('Incomplete bridge status payload')
      }
      return { wsUrl, connected }
    }

    async function fetchVerifiedBridgeAddress(location) {
      try {
        const response = await fetch(`${location.origin}${BRIDGE_CONFIG_PATH}`, {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(1_500),
        })
        if (!response.ok) return ''
        const body = await response.json()
        return validBridgeWsUrl(body?.wsUrl)
      } catch {
        return ''
      }
    }

    function installStyle() {
      if (typeof document === 'undefined') return () => {}
      let style = document.getElementById(STYLE_DOM_ID)
        ?? document.querySelector(`style[data-plugin="omnimux-browser"][data-path=${JSON.stringify(STYLE_PATH)}]`)
      let owned = false
      if (style === null) {
        style = document.createElement('style')
        style.id = STYLE_DOM_ID
        style.dataset.plugin = 'omnimux-browser'
        style.dataset.path = STYLE_PATH
        document.head.append(style)
        owned = true
      }
      if (style.textContent !== STYLE_TEXT) {
        style.textContent = STYLE_TEXT
      }
      return () => {
        if (owned) style.remove()
      }
    }

    function BridgeAddressRow({ t }) {
      const [address, setAddress] = React.useState('')
      const [connected, setConnected] = React.useState(null)
      const [status, setStatus] = React.useState('loading')
      const [copied, setCopied] = React.useState(false)
      const [copyFallback, setCopyFallback] = React.useState(false)
      const [advancedOpen, setAdvancedOpen] = React.useState(false)
      const addressRef = React.useRef('')
      const statusRef = React.useRef('loading')
      const advancedOpenRef = React.useRef(false)
      const userToggledRef = React.useRef(false)
      const valueRef = React.useRef(null)
      const loadSeqRef = React.useRef(0)
      const copySeqRef = React.useRef(0)
      const inFlightRef = React.useRef(false)
      const mountedRef = React.useRef(true)

      React.useEffect(() => {
        advancedOpenRef.current = advancedOpen
        if (!advancedOpen) {
          copySeqRef.current += 1
          setCopyFallback(false)
        }
      }, [advancedOpen])

      React.useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
          copySeqRef.current += 1
        }
      }, [])

      const loadConfig = React.useCallback((options = {}) => {
        const silent = Boolean(options?.silent)
        if (silent && inFlightRef.current) return
        const seq = ++loadSeqRef.current
        inFlightRef.current = true
        copySeqRef.current += 1
        setCopyFallback(false)
        if (!silent) {
          addressRef.current = ''
          statusRef.current = 'loading'
          setAddress('')
          setCopied(false)
          setStatus('loading')
        }
        void fetchBridgeStatus(window.location).then(async (config) => {
          if (!mountedRef.current || loadSeqRef.current !== seq) return
          let resolvedUrl = config.wsUrl
          if (resolvedUrl === '') {
            copySeqRef.current += 1
            addressRef.current = ''
            setAddress('')
            setCopied(false)
            setCopyFallback(false)
            resolvedUrl = await fetchVerifiedBridgeAddress(window.location)
            if (!mountedRef.current || loadSeqRef.current !== seq) return
          }
          if (resolvedUrl !== addressRef.current || resolvedUrl === '') {
            copySeqRef.current += 1
            setCopied(false)
            setCopyFallback(false)
          }
          addressRef.current = resolvedUrl
          statusRef.current = 'ready'
          setAddress(resolvedUrl)
          setConnected(config.connected)
          setStatus('ready')
          if (!userToggledRef.current && config.connected !== null) {
            const nextOpen = !config.connected
            advancedOpenRef.current = nextOpen
            setAdvancedOpen(nextOpen)
          }
        }).catch(() => {
          if (!mountedRef.current || loadSeqRef.current !== seq) return
          copySeqRef.current += 1
          addressRef.current = ''
          statusRef.current = 'error'
          setAddress('')
          setCopied(false)
          setCopyFallback(false)
          setConnected(null)
          setStatus('error')
          if (!userToggledRef.current) {
            advancedOpenRef.current = true
            setAdvancedOpen(true)
          }
        }).finally(() => {
          if (loadSeqRef.current === seq) inFlightRef.current = false
        })
      }, [])

      React.useEffect(() => {
        loadConfig()
        const onFocus = () => { loadConfig({ silent: true }) }
        const onVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            loadConfig({ silent: true })
          }
        }
        const pollTimer = typeof window !== 'undefined' && typeof window.setInterval === 'function'
          ? window.setInterval(() => {
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
              loadConfig({ silent: true })
            }, 5_000)
          : null
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('focus', onFocus)
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibility)
        }
        return () => {
          loadSeqRef.current += 1
          inFlightRef.current = false
          if (pollTimer !== null && typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
            window.clearInterval(pollTimer)
          }
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('focus', onFocus)
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibility)
          }
        }
      }, [loadConfig])

      React.useEffect(() => {
        if (!copied) return undefined
        const timer = window.setTimeout(() => setCopied(false), 1_500)
        return () => window.clearTimeout(timer)
      }, [copied])

      const onCopy = React.useCallback(async () => {
        const targetAddress = addressRef.current
        if (targetAddress === '' || statusRef.current === 'error') return
        const seq = ++copySeqRef.current
        setCopyFallback(false)
        try {
          await navigator.clipboard.writeText(targetAddress)
          if (!mountedRef.current || copySeqRef.current !== seq || addressRef.current !== targetAddress || statusRef.current === 'error') return
          setCopied(true)
        } catch {
          if (!mountedRef.current || !advancedOpenRef.current || copySeqRef.current !== seq || addressRef.current !== targetAddress || statusRef.current === 'error') return
          const selection = window.getSelection()
          const node = valueRef.current
          if (selection !== null && node instanceof HTMLElement && node.isConnected) {
            const range = document.createRange()
            range.selectNodeContents(node)
            selection.removeAllRanges()
            selection.addRange(range)
            setCopyFallback(true)
          }
        }
      }, [])

      const badgeText = status === 'loading'
        ? t('bridgeAddress.statusChecking')
        : status === 'error'
          ? t('bridgeAddress.statusUnavailable')
          : connected === true
            ? t('bridgeAddress.statusConnected')
            : connected === false
              ? t('bridgeAddress.statusDisconnected')
              : t('bridgeAddress.statusUnknown')
      const badgeClass = status === 'loading'
        ? 'dshBridgeStatusBadge is-loading'
        : status === 'error'
          ? 'dshBridgeStatusBadge is-error'
          : connected === true
            ? 'dshBridgeStatusBadge is-connected'
            : connected === false
              ? 'dshBridgeStatusBadge is-disconnected'
              : 'dshBridgeStatusBadge is-loading'

      const addressValue = status === 'loading' && address === ''
        ? t('bridgeAddress.loading')
        : address

      return React.createElement(
        'div',
        { className: 'dshBridgeAddressRow' },
        React.createElement(
          'div',
          { className: 'dshBridgeAddressHeader' },
          React.createElement(
            'div',
            { className: 'dshBridgeAddressTitleGroup' },
            React.createElement('div', { className: 'dshBridgeAddressTitle' }, t('bridgeAddress.title')),
            React.createElement('span', { className: badgeClass, role: 'status' }, badgeText),
          ),
          React.createElement(
            'div',
            { className: 'dshBridgeAddressActions' },
            React.createElement(
              'button',
              {
                type: 'button',
                className: 'dshBridgeAdvToggle',
                'aria-expanded': String(advancedOpen),
                onClick: () => {
                  userToggledRef.current = true
                  const next = !advancedOpenRef.current
                  advancedOpenRef.current = next
                  if (!next) {
                    copySeqRef.current += 1
                    setCopyFallback(false)
                  }
                  setAdvancedOpen(next)
                },
              },
              t('bridgeAddress.advancedToggle'),
            ),
          ),
        ),
        status === 'error'
          ? React.createElement(
              'div',
              { className: 'dshBridgeAddressErrorRow', role: 'alert' },
              React.createElement('p', { className: 'dshBridgeAddressErrorText' }, t('bridgeAddress.unavailable')),
              React.createElement(
                'button',
                {
                  type: 'button',
                  className: 'dshBridgeRetry',
                  onClick: () => { loadConfig() },
                },
                t('bridgeAddress.retry'),
              ),
            )
          : null,
        advancedOpen
          ? React.createElement(
              React.Fragment,
              null,
              React.createElement('p', { className: 'dshBridgeAddressHelp' }, t('bridgeAddress.help')),
              React.createElement(
                'div',
                { className: 'dshBridgeAddressBody' },
                React.createElement(
                  'code',
                  {
                    ref: valueRef,
                    className: 'dshBridgeAddressValue',
                    title: address || undefined,
                  },
                  addressValue,
                ),
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dshBridgeAddressCopy',
                    disabled: address === '' || status === 'error',
                    onClick: () => { void onCopy() },
                  },
                  copied ? t('bridgeAddress.copied') : t('bridgeAddress.copy'),
                ),
              ),
              copyFallback
                ? React.createElement('p', { className: 'dshBridgeCopyFallback', role: 'status' }, t('bridgeAddress.copyFallback'))
                : null,
            )
          : null,
      )
    }

    function isValidPendingPairing(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
      if (typeof raw.requestId !== 'string' || raw.requestId === '') return false
      if (typeof raw.code !== 'string' || raw.code === '') return false
      if (typeof raw.csrfToken !== 'string' || raw.csrfToken === '') return false
      return typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt)
    }

    function PairingApprovalOverlay({ t }) {
      const [pending, setPending] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [outcome, setOutcome] = React.useState(null)
      const [errorText, setErrorText] = React.useState('')
      const dismissedRef = React.useRef('')
      const activeIdRef = React.useRef('')
      const inFlightRef = React.useRef(false)
      const busyRef = React.useRef(false)
      const outcomeRef = React.useRef(null)
      const seqRef = React.useRef(0)
      const clearTimerRef = React.useRef(null)
      const mountedRef = React.useRef(true)

      React.useEffect(() => { busyRef.current = busy }, [busy])
      React.useEffect(() => { outcomeRef.current = outcome }, [outcome])

      const scheduleClear = React.useCallback((requestId, delayMs) => {
        if (clearTimerRef.current !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
          window.clearTimeout(clearTimerRef.current)
        }
        if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return
        clearTimerRef.current = window.setTimeout(() => {
          clearTimerRef.current = null
          if (!mountedRef.current || activeIdRef.current !== requestId) return
          activeIdRef.current = ''
          outcomeRef.current = null
          setPending(null)
          setOutcome(null)
          setErrorText('')
          busyRef.current = false
          setBusy(false)
        }, delayMs)
      }, [])

      const pollPending = React.useCallback(() => {
        if (inFlightRef.current || busyRef.current) return
        const seq = ++seqRef.current
        inFlightRef.current = true
        const timeoutSignal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(1_500)
          : undefined
        void fetch(`${window.location.origin}${BRIDGE_PAIR_PENDING_PATH}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: timeoutSignal,
        }).then(async (response) => {
          if (!mountedRef.current || seqRef.current !== seq || busyRef.current || !response.ok) return
          const body = await response.json()
          if (!mountedRef.current || seqRef.current !== seq || busyRef.current) return
          if (!body || typeof body !== 'object' || Array.isArray(body)) return
          if (body.pending === null) {
            if (!outcomeRef.current) {
              activeIdRef.current = ''
              setPending(null)
              setErrorText('')
            }
            return
          }
          if (!isValidPendingPairing(body.pending)) return
          if (body.pending.requestId === dismissedRef.current) return
          if (activeIdRef.current !== body.pending.requestId) {
            if (clearTimerRef.current !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
              window.clearTimeout(clearTimerRef.current)
              clearTimerRef.current = null
            }
            activeIdRef.current = body.pending.requestId
            outcomeRef.current = null
            setOutcome(null)
            setErrorText('')
          }
          setPending(body.pending)
        }).catch((err) => {
          // Transient poll failures stay silent in UI so desktop usage is never interrupted.
          if (typeof console !== 'undefined' && typeof console.debug === 'function') {
            console.debug('[omnimux-browser] pairing pending poll skipped:', err?.name || 'Error')
          }
        }).finally(() => {
          if (seqRef.current === seq) inFlightRef.current = false
        })
      }, [])

      React.useEffect(() => {
        mountedRef.current = true
        pollPending()
        const onFocus = () => { pollPending() }
        const onVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            pollPending()
          }
        }
        const pollTimer = typeof window !== 'undefined' && typeof window.setInterval === 'function'
          ? window.setInterval(() => {
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
              pollPending()
            }, 1_500)
          : null
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('focus', onFocus)
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('visibilitychange', onVisibility)
        }
        return () => {
          mountedRef.current = false
          seqRef.current += 1
          inFlightRef.current = false
          if (clearTimerRef.current !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
            window.clearTimeout(clearTimerRef.current)
            clearTimerRef.current = null
          }
          if (pollTimer !== null && typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
            window.clearInterval(pollTimer)
          }
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('focus', onFocus)
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('visibilitychange', onVisibility)
          }
        }
      }, [pollPending])

      const submitDecision = React.useCallback((action) => {
        if (!pending || busyRef.current) return
        const target = pending
        const url = `${window.location.origin}${action === 'approve' ? BRIDGE_PAIR_APPROVE_PATH : BRIDGE_PAIR_CANCEL_PATH}`
        // Invalidate any in-flight poll so stale responses cannot replace the request being decided or strand busy=true.
        seqRef.current += 1
        inFlightRef.current = false
        busyRef.current = true
        setBusy(true)
        setErrorText('')
        void fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ requestId: target.requestId, csrfToken: target.csrfToken }),
        }).then(async (res) => {
          if (!mountedRef.current || activeIdRef.current !== target.requestId) return
          if (res.ok) {
            const nextOutcome = action === 'approve' ? 'approved' : 'cancelled'
            dismissedRef.current = target.requestId
            outcomeRef.current = nextOutcome
            setOutcome(nextOutcome)
            busyRef.current = false
            setBusy(false)
            scheduleClear(target.requestId, 1_500)
            return
          }
          if (res.status === 404) {
            let data = null
            try {
              data = await res.json()
            } catch (parseErr) {
              console.warn('[omnimux-browser] pairing decision 404 body parse failed:', parseErr?.name || 'Error')
              data = null
            }
            if (!mountedRef.current || activeIdRef.current !== target.requestId) return
            dismissedRef.current = target.requestId
            const nextOutcome = data && data.status === 'approved'
              ? 'approved'
              : data && data.status === 'cancelled'
                ? 'cancelled'
                : 'expired'
            outcomeRef.current = nextOutcome
            setOutcome(nextOutcome)
            busyRef.current = false
            setBusy(false)
            if (nextOutcome !== 'expired') scheduleClear(target.requestId, 1_500)
            return
          }
          busyRef.current = false
          setBusy(false)
          setErrorText(t('pairingOverlay.failed'))
        }).catch((err) => {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[omnimux-browser] pairing decision failed:', err?.name || 'Error')
          }
          if (!mountedRef.current || activeIdRef.current !== target.requestId) return
          busyRef.current = false
          setBusy(false)
          setErrorText(t('pairingOverlay.failed'))
        })
      }, [pending, scheduleClear, t])

      const onDismiss = React.useCallback(() => {
        if (!pending) return
        dismissedRef.current = pending.requestId
        activeIdRef.current = ''
        outcomeRef.current = null
        if (clearTimerRef.current !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
          window.clearTimeout(clearTimerRef.current)
          clearTimerRef.current = null
        }
        setPending(null)
        setOutcome(null)
        setErrorText('')
        busyRef.current = false
        setBusy(false)
      }, [pending])

      if (!pending) return null

      const outcomeText = outcome === 'approved'
        ? t('pairingOverlay.approved')
        : outcome === 'cancelled'
          ? t('pairingOverlay.cancelled')
          : outcome === 'expired'
            ? t('pairingOverlay.expired')
            : ''

      return React.createElement(
        'aside',
        { className: 'dshBridgePairingOverlay', role: 'dialog', 'aria-label': t('pairingOverlay.title') },
        React.createElement(
          'div',
          { className: 'dshBridgePairingHeader' },
          React.createElement('h2', { className: 'dshBridgePairingTitle' }, t('pairingOverlay.title')),
          React.createElement(
            'button',
            {
              type: 'button',
              className: 'dshBridgePairingClose',
              'aria-label': t('pairingOverlay.dismiss'),
              onClick: onDismiss,
            },
            '×',
          ),
        ),
        outcome
          ? React.createElement(
              'p',
              {
                className: outcome === 'expired' ? 'dshBridgePairingError' : 'dshBridgePairingStatus',
                role: 'status',
              },
              outcomeText,
            )
          : React.createElement(
              React.Fragment,
              null,
              React.createElement('p', { className: 'dshBridgePairingLabel' }, t('pairingOverlay.label')),
              React.createElement('div', { className: 'dshBridgePairingCode' }, pending.code),
              React.createElement('p', { className: 'dshBridgePairingHint' }, t('pairingOverlay.hint')),
              errorText
                ? React.createElement('p', { className: 'dshBridgePairingError', role: 'alert' }, errorText)
                : null,
              React.createElement(
                'div',
                { className: 'dshBridgePairingActions' },
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dshBridgePairingApprove',
                    disabled: busy,
                    onClick: () => { submitDecision('approve') },
                  },
                  t('pairingOverlay.approve'),
                ),
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'dshBridgePairingCancel',
                    disabled: busy,
                    onClick: () => { submitDecision('cancel') },
                  },
                  t('pairingOverlay.cancel'),
                ),
              ),
            ),
      )
    }

    function apply(ctx) {
      ctx.effect(() => installStyle(), 'bridge-browser: settings row styles')
      ctx.effect(
        () => ctx.locale.register(LOCALE_NS, dictionaries),
        'bridge-browser: settings dictionaries',
      )
      // Keep shell.overlay registered before settings.general.item so single-slot test stubs still observe BridgeAddressRow last.
      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'bridge-browser-pairing-overlay',
        order: 80,
        locale: LOCALE_NS,
      }, PairingApprovalOverlay))
      ctx.slots.inject('settings.general.item', () => ctx.slots.register({
        name: 'settings.general.item',
        id: 'bridge-browser-address',
        order: 100,
        locale: LOCALE_NS,
      }, BridgeAddressRow))
    }

    module.exports.apply = apply
    module.exports.inject = inject
    return module.exports
  },
})
