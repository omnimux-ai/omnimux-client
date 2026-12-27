import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const require = createRequire(import.meta.url)

async function loadRuntimeBundle(authStub) {
  const output = await build({
    stdin: {
      contents: `
        export { RuntimeModeSection, AgentPanel } from './RuntimeModeSection.jsx'
        export { useAgentOAuth } from './use-agent-oauth.js'
      `,
      resolveDir: here,
      loader: 'jsx',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [resolve(repo, 'plugins/omnimux/node_modules')],
    external: ['react', 'react-dom', 'dsh-ui-kit', './use-omnimux-auth.js'],
    loader: { '.jsx': 'jsx', '.js': 'jsx' },
  })

  const dshStub = {
    Button: ({ children, onClick, disabled, loading, variant, role, className, ...rest }) => React.createElement('button', {
      type: 'button',
      role,
      className,
      disabled: Boolean(disabled),
      'data-variant': variant,
      'data-loading': loading ? 'true' : undefined,
      onClick,
      ...rest,
    }, children),
    DropdownSelect: ({ id, value, options, disabled, onChange }) => React.createElement('select', {
      id,
      value: value ?? '',
      disabled: Boolean(disabled),
      onChange: (e) => onChange?.(e.target.value),
    }, (options || []).map((opt) => React.createElement('option', {
      key: opt.value,
      value: opt.value,
      disabled: Boolean(opt.disabled),
    }, opt.label))),
    InputField: ({ value, onChange, disabled, suffix, ...rest }) => React.createElement('div', null,
      React.createElement('input', { value: value ?? '', disabled: Boolean(disabled), onChange, ...rest }),
      suffix || null,
    ),
    ConfirmModal: ({ open, onConfirm, confirmLabel, confirmLoading }) => (open
      ? React.createElement('div', { 'data-confirm-modal': 'true' },
          React.createElement('button', {
            type: 'button',
            'data-confirm-action': 'true',
            'data-loading': confirmLoading ? 'true' : undefined,
            onClick: onConfirm,
          }, confirmLabel),
        )
      : null),
  }

  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id === 'dsh-ui-kit') return dshStub
    if (id === './use-omnimux-auth.js') return authStub
    return require(id)
  }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports
}

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' })
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    CustomEvent: globalThis.CustomEvent,
    Event: globalThis.Event,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.Event = dom.window.Event
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return {
    dom,
    restore() {
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.CustomEvent = prev.CustomEvent
      globalThis.Event = prev.Event
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT
      dom.window.close()
    },
  }
}

async function flushUi(ms = 20) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

function jsonResp(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function makeClaudeAgent(overrides = {}) {
  return {
    id: 'claude',
    name: 'Claude Code',
    installed: true,
    version: '1.0.0',
    models: ['claude-sonnet-4'],
    modelsSource: 'live',
    cliModels: ['claude-sonnet-4'],
    cliModelsSource: 'live',
    auth: { state: 'signed-out', method: 'file', loginSupported: true },
    subscription: {
      supported: true,
      usesLocalCli: true,
      connected: false,
      credentialStored: false,
      isChatDefault: false,
      oauthMethods: ['browser'],
      cliImport: { supported: true, importable: true, source: 'file', reason: 'ready' },
      liveModels: [],
      activeOAuth: null,
    },
    ...overrides,
  }
}

describe('RuntimeModeSection & useAgentOAuth async isolation and guards', () => {
  it('hydrates updatingIds, treats 409 update-in-progress as updating state, isolates tabs, guards double clicks, and delegates cloud sign-in', async () => {
    const env = setupDom()
    const { createRoot } = await import('react-dom/client')
    const container = env.dom.window.document.getElementById('root')
    let root = createRoot(container)
    const t = (k, params) => {
      let s = zh[k] || k
      if (params) for (const [pk, pv] of Object.entries(params)) s = s.replace(`{${pk}}`, String(pv))
      return s
    }

    let authPhase = 'need-login'
    let beginLoginCalls = 0
    let ensureLoginCalls = []
    let recheckCalls = 0
    const authStub = {
      openAuthUrl: () => {},
      useOmnimuxAuth: () => ({
        state: { phase: authPhase, profile: authPhase === 'ready' ? { display_name: 'Tester' } : undefined },
        beginLogin: async () => { beginLoginCalls += 1 },
        signOut: async () => {},
        recheck: async () => { recheckCalls += 1 },
      }),
    }

    const { RuntimeModeSection } = await loadRuntimeBundle(authStub)
    const scopeSnapshot = {
      status: 'ready',
      writable: true,
      value: { runtimeAgentId: 'claude', runtimeAgentModel: '', byokProviders: [], scenarioBindings: {} },
    }
    const scope = {
      getSnapshot: () => scopeSnapshot,
      subscribe: () => () => {},
      set: async () => {},
      adoptRevision: async () => {},
    }

    let updatingIdsResponse = ['claude']
    let updatePosts = 0
    let loginPosts = 0
    let oauthStartPosts = 0
    let importPosts = 0
    let releaseLogin = null
    let releaseOAuthStart = null
    let releaseImport = null
    let return409OnUpdate = false

    globalThis.fetch = async (url, init = {}) => {
      const path = String(url)
      if (path.startsWith('/omnimux/agents/updates')) {
        return jsonResp({
          checkedAt: 1,
          updates: { claude: { state: 'available', latest: '2.0.0', supported: true } },
          updatingIds: updatingIdsResponse,
        })
      }
      if (path.startsWith('/omnimux/agents/update') && init.method === 'POST') {
        updatePosts += 1
        if (return409OnUpdate) {
          return jsonResp({ ok: false, error: 'update-in-progress' }, 409)
        }
        return jsonResp({ ok: true, version: '2.0.0' })
      }
      if (path.startsWith('/omnimux/agents/login') && init.method === 'POST') {
        loginPosts += 1
        return new Promise((resolve) => {
          releaseLogin = () => resolve(jsonResp({ ok: true, launched: true, mode: 'terminal' }))
        })
      }
      if (path.startsWith('/omnimux/agents/oauth/start') && init.method === 'POST') {
        oauthStartPosts += 1
        return new Promise((resolve) => {
          releaseOAuthStart = () => resolve(jsonResp({ ok: true, attemptId: 'att_1', status: 'awaiting_user', agentId: 'claude' }))
        })
      }
      if (path.startsWith('/omnimux/agents/import-auth') && init.method === 'POST') {
        importPosts += 1
        return new Promise((resolve) => {
          releaseImport = () => resolve(jsonResp({ ok: true, connected: true, defaultModel: 'claude-sonnet-4' }))
        })
      }
      if (path.startsWith('/omnimux/agents')) {
        return jsonResp({ agents: [makeClaudeAgent()], updatingIds: updatingIdsResponse })
      }
      if (path.startsWith('/omnimux/byok/config')) {
        return jsonResp({ revision: 1, providers: [] })
      }
      return jsonResp({})
    }

    const findBtn = (text) => [...container.querySelectorAll('button')].find((b) => b.textContent.includes(text))

    try {
      // 1. Mount hydrates updatingIds=['claude'] -> Update button spins & is disabled, segmented tabs stay unlocked
      await act(async () => { root.render(React.createElement(RuntimeModeSection, { t, scope })) })
      await flushUi()

      const updateBtnHydrated = findBtn(zh['runtime.cliUpdating'])
      assert.ok(updateBtnHydrated, 'Update button must hydrate into cliUpdating state')
      assert.equal(updateBtnHydrated.getAttribute('data-loading'), 'true')
      assert.equal(updateBtnHydrated.disabled, true)
      assert.equal(container.textContent.includes(zh['runtime.testingConnection']), false)

      // 2. Cloud banner delegates to window.__omnimuxAuth.ensureLogin and triggers recheck on success
      env.dom.window.__omnimuxAuth = {
        ensureLogin: (opts) => {
          ensureLoginCalls.push(opts)
          opts.onSuccess?.()
        },
      }
      await act(async () => { findBtn(zh['runtime.loginOrRegister']).click() })
      assert.equal(ensureLoginCalls.length, 1)
      assert.equal(ensureLoginCalls[0].kind, 'explicit')
      assert.equal(ensureLoginCalls[0].reason, zh['auth.gate.reason.account'])
      assert.equal(recheckCalls, 1)
      assert.equal(beginLoginCalls, 0)

      // Fallback to auth.beginLogin when gate is absent
      delete env.dom.window.__omnimuxAuth
      await act(async () => { findBtn(zh['runtime.loginOrRegister']).click() })
      assert.equal(beginLoginCalls, 1)

      // Banner button spins/disables when auth phase is waiting
      authPhase = 'waiting'
      await act(async () => { root.render(React.createElement(RuntimeModeSection, { t, scope })) })
      const bannerBtn = container.querySelector('.omx-banner-btn')
      assert.equal(bannerBtn.disabled, true)
      assert.equal(bannerBtn.getAttribute('data-loading'), 'true')
      authPhase = 'need-login'

      // 3. Re-mount with empty updatingIds -> test 409 update-in-progress handling
      updatingIdsResponse = []
      return409OnUpdate = true
      await act(async () => { root.unmount() })
      root = createRoot(container)
      await act(async () => { root.render(React.createElement(RuntimeModeSection, { t, scope })) })
      await flushUi()

      const updateReadyBtn = findBtn('更新到 2.0.0')
      assert.ok(updateReadyBtn)
      await act(async () => {
        updateReadyBtn.click()
        updateReadyBtn.click()
      })
      await flushUi()
      assert.equal(updatePosts, 1, 'updateAgent must ignore synchronous double-click')
      assert.equal(container.textContent.includes(zh['runtime.cliUpdateFail']), false, '409 update-in-progress must not show cliUpdateFail')
      assert.equal(findBtn(zh['runtime.cliUpdating'])?.getAttribute('data-loading'), 'true')

      // 4. Segmented tabs stay unlocked and testingConnection hidden during import-auth & double-click guarded
      const importBtn = container.querySelector('[data-agent-footer-primary="import"]')
      assert.ok(importBtn)
      await act(async () => {
        importBtn.click()
        importBtn.click()
      })
      assert.equal(importPosts, 1, 'importCliAuth must guard synchronous double-click')
      const tabs = [...container.querySelectorAll('[role="tab"]')]
      assert.equal(tabs.length, 2)
      assert.equal(tabs.every((tab) => !tab.disabled), true, 'segmented tabs must never lock during agent import')
      assert.equal(container.textContent.includes(zh['runtime.testingConnection']), false, 'testingConnection must only show when agentAction === connect')
      await act(async () => { releaseImport() })
      await flushUi()

      // 5. OAuth start disables/spins OAuth CTA during POST /oauth/start and guards double-click
      const oauthBtn = findBtn(zh['runtime.oauthBrowserAltCta'])
      assert.ok(oauthBtn)
      await act(async () => {
        oauthBtn.click()
        oauthBtn.click()
      })
      assert.equal(oauthStartPosts, 1, 'startOAuth must guard synchronous double-click')
      assert.equal(oauthBtn.disabled, true)
      await act(async () => { releaseOAuthStart() })
      await flushUi()
      // Cancel active OAuth or keep clean; confirm login flow hides testingConnection too
      updatingIdsResponse = []
      await act(async () => { root.unmount() })
      root = createRoot(container)
      await act(async () => { root.render(React.createElement(RuntimeModeSection, { t, scope })) })
      await flushUi()

      const loginBtn = container.querySelector('[data-agent-footer-primary="continue"]')
      if (loginBtn) {
        await act(async () => {
          loginBtn.click()
          loginBtn.click()
        })
        assert.equal(loginPosts, 1)
        assert.equal(container.textContent.includes(zh['runtime.testingConnection']), false)
        assert.equal([...container.querySelectorAll('[role="tab"]')].every((tab) => !tab.disabled), true)
        await act(async () => { releaseLogin() })
        await flushUi()
      }
    } finally {
      await act(async () => { root.unmount() })
      env.restore()
    }
  })

  it('stops OAuth status polling and surfaces error after 5 consecutive poll failures', async () => {
    const env = setupDom()
    const { createRoot } = await import('react-dom/client')
    const container = env.dom.window.document.getElementById('root')
    const root = createRoot(container)
    const { useAgentOAuth } = await loadRuntimeBundle({ openAuthUrl: () => {}, useOmnimuxAuth: () => ({ state: { phase: 'need-login' } }) })

    const origSetInterval = globalThis.setInterval
    const origClearInterval = globalThis.clearInterval
    let pollCb = null
    let clearedCount = 0
    globalThis.setInterval = (fn) => {
      pollCb = fn
      return 77
    }
    globalThis.clearInterval = (id) => {
      if (id === 77) {
        clearedCount += 1
        pollCb = null
      }
    }

    let statusCalls = 0
    globalThis.fetch = async (url) => {
      const path = String(url)
      if (path.startsWith('/omnimux/agents/oauth/start')) {
        return jsonResp({ ok: true, attemptId: 'att_poll_1', status: 'awaiting_user', agentId: 'claude' })
      }
      if (path.startsWith('/omnimux/agents/oauth/status')) {
        statusCalls += 1
        return jsonResp({ error: 'gateway-down' }, 502)
      }
      return jsonResp({})
    }

    const errors = []
    let hook = null
    const aliveRef = { current: true }
    function Harness() {
      hook = useAgentOAuth({
        agents: [makeClaudeAgent()],
        selectedAgent: 'claude',
        isOnboarding: false,
        agentModel: '',
        busy: false,
        aliveRef,
        t: (k) => zh[k] || k,
        setError: () => {},
        setNotice: () => {},
        settleAuthorized: async () => {},
        showConnectionError: (err) => errors.push(err instanceof Error ? err.message : String(err)),
      })
      return null
    }

    try {
      await act(async () => { root.render(React.createElement(Harness)) })
      await act(async () => { await hook.startOAuth(makeClaudeAgent(), 'browser') })
      assert.ok(pollCb, 'polling interval must start for active attempt')

      for (let i = 1; i <= 4; i += 1) {
        await act(async () => {
          pollCb?.()
          await new Promise((r) => setTimeout(r, 10))
        })
        assert.equal(errors.length, 0, `failure ${i} must not abort poll yet`)
        assert.ok(pollCb)
      }

      await act(async () => {
        pollCb?.()
        await new Promise((r) => setTimeout(r, 10))
      })
      assert.equal(statusCalls, 5)
      assert.equal(clearedCount > 0, true)
      assert.equal(pollCb, null, 'poll must stop after 5 consecutive errors')
      assert.equal(errors.length, 1)
      assert.match(errors[0], /gateway-down/)
    } finally {
      aliveRef.current = false
      await act(async () => { root.unmount() })
      globalThis.setInterval = origSetInterval
      globalThis.clearInterval = origClearInterval
      env.restore()
    }
  })
})
