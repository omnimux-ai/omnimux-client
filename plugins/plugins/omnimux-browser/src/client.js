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
    ].join('')
    const inject = ['slots', 'locale']

    const dictionaries = {
      zh: {
        'bridgeAddress.title': '浏览器连接',
        'bridgeAddress.statusConnected': '浏览器扩展：已连接',
        'bridgeAddress.statusDisconnected': '浏览器扩展：未连接',
        'bridgeAddress.statusUnknown': '浏览器扩展：状态未知',
        'bridgeAddress.statusUnavailable': '浏览器扩展：状态获取失败',
        'bridgeAddress.statusChecking': '正在检查连接…',
        'bridgeAddress.advancedToggle': '高级连接地址',
        'bridgeAddress.help': '扩展会自动发现并配对；仅需手动连接时再复制此地址',
        'bridgeAddress.copy': '复制',
        'bridgeAddress.copied': '已复制',
        'bridgeAddress.copyFallback': '已选中地址，请按 Ctrl/⌘+C 复制',
        'bridgeAddress.loading': '正在读取…',
        'bridgeAddress.unavailable': '暂时无法读取连接状态',
        'bridgeAddress.retry': '重试',
      },
      en: {
        'bridgeAddress.title': 'Browser extension bridge',
        'bridgeAddress.statusConnected': 'Browser extension: Connected',
        'bridgeAddress.statusDisconnected': 'Browser extension: Disconnected',
        'bridgeAddress.statusUnknown': 'Browser extension: Status unknown',
        'bridgeAddress.statusUnavailable': 'Browser extension: Status unavailable',
        'bridgeAddress.statusChecking': 'Checking connection…',
        'bridgeAddress.advancedToggle': 'Advanced address',
        'bridgeAddress.help': 'The extension connects automatically; copy this address only for manual setup.',
        'bridgeAddress.copy': 'Copy',
        'bridgeAddress.copied': 'Copied',
        'bridgeAddress.copyFallback': 'Selected — press Ctrl/⌘+C to copy',
        'bridgeAddress.loading': 'Loading…',
        'bridgeAddress.unavailable': 'Bridge status unavailable',
        'bridgeAddress.retry': 'Retry',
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

    function apply(ctx) {
      ctx.effect(() => installStyle(), 'bridge-browser: settings row styles')
      ctx.effect(
        () => ctx.locale.register(LOCALE_NS, dictionaries),
        'bridge-browser: settings dictionaries',
      )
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
