import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { apply, SOCIAL_TOOL_NAMES } from '../index.js'
import { createHttpHandler } from '../http-routes.js'
import { EXPLORE_ITEM_ID, SOCIAL_TAB_ID } from './nav-constants.js'
import { SOCIAL_PLATFORMS } from './platforms.js'
import { STYLES } from './styles.js'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children,
  Input: (props) => h('input', props),
  Modal: ({ open, title, description, children, footer }) => (open
    ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer)
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
    'div',
    null,
    anchor,
    children,
    open ? h('div', { role: 'menu' }, items.map((item) => h('button', {
      key: item.id,
      type: 'button',
      role: 'menuitem',
      onClick: () => onSelect?.(item.id),
    }, item.label))) : null,
  ),
}
const primitives = new Proxy(basePrimitives, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadClientModule(relPath) {
  const entry = resolve(here, relPath)
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: entry.endsWith('.jsx') ? 'jsx' : 'js' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(
    mod,
    mod.exports,
    (id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(id)),
  )
  return mod.exports
}

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const makeTranslator = (dict) => (key) => (typeof dict[key] === 'string' ? dict[key] : key)
const tZh = makeTranslator(zh)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolveFn) => setTimeout(resolveFn, 0))
    })
  }
}

const dirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-e2e-'))
  dirs.push(d)
  return d
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Stage 1 end-to-end HTTP + tool parity & real React+DOM UI behaviors', () => {
  it('runs complete account lifecycle through HTTP routes backed by plugin apply dispatcher', async () => {
    const dir = await makeDir()
    const registeredTools = new Map()
    const mockCtx = {
      tools: {
        register: (tool) => registeredTools.set(tool.name, tool),
        list: () => [...registeredTools.values()],
      },
      logger: { warn: () => {}, info: () => {} },
      effect: () => {},
    }

    const providedServices = new Map()
    mockCtx.provide = (name, value) => { providedServices.set(name, value) }

    const handle = apply(mockCtx, {
      releaseChannel: 'development',
      home: dir,
      dshHome: join(dir, 'dsh'),
    })
    assert.ok(providedServices.has('omnimuxSocial'), 'omnimuxSocial Cordis seam must be provided')
    const socialSeam = providedServices.get('omnimuxSocial')
    assert.equal(typeof socialSeam.listAccounts, 'function')
    assert.equal(typeof socialSeam.managePublish, 'function')
    assert.equal(typeof socialSeam.getDataCollectionCapabilities, 'function')
    assert.equal(typeof socialSeam.collectProfile, 'function')
    assert.equal(typeof socialSeam.collectPost, 'function')
    assert.deepEqual([...registeredTools.keys()].sort(), [...SOCIAL_TOOL_NAMES].sort())
    assert.equal(SOCIAL_TOOL_NAMES.length, 10)
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_publish_manage'))
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_analytics'))
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_data_collect'))
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_risk_manage'))

    const capsFromSeam = socialSeam.getDataCollectionCapabilities()
    assert.equal(capsFromSeam.ok, true)
    assert.equal(capsFromSeam.channel, 'omnimux_social')
    const capsFromTool = await registeredTools.get('social_data_collect').execute({ action: 'capabilities' })
    assert.equal(capsFromTool.ok, true)
    assert.deepEqual(capsFromTool.platforms, capsFromSeam.platforms)

    // Schema parity check under additionalProperties: false
    const acctSchema = registeredTools.get('social_accounts_manage').parameters.properties
    for (const k of ['status', 'notes', 'cdp', 'createProfile', 'profileName']) {
      assert.ok(k in acctSchema, `social_accounts_manage missing schema property "${k}"`)
    }
    const pubSchema = registeredTools.get('social_publish_manage').parameters.properties
    for (const k of ['recordId', 'taskId', 'platform', 'title', 'caption', 'accountIds', 'resolution', 'confirm']) {
      assert.ok(k in pubSchema, `social_publish_manage missing schema property "${k}"`)
    }
    const riskSchema = registeredTools.get('social_risk_manage').parameters.properties
    for (const k of ['action', 'accountId', 'stage', 'exitKey']) {
      assert.ok(k in riskSchema, `social_risk_manage missing schema property "${k}"`)
    }
    // manual_override is UI-Only and must never be offered in the agent tool action enum
    assert.equal(riskSchema.action.enum.includes('manual_override'), false)
    const runtimeSchema = registeredTools.get('social_runtime_manage').parameters.properties
    for (const k of ['host', 'port', 'kind', 'username', 'password', 'persona_id', 'blocklists', 'sourceProfileId', 'targetProfileIds', 'profileIds', 'typing', 'detectUrl']) {
      assert.ok(k in runtimeSchema, `social_runtime_manage missing schema property "${k}"`)
    }

    const http = createHttpHandler(handle.dispatcher, mockCtx.logger)
    const dataCaps = await http.dispatch({ method: 'GET', url: '/omnimux/social/data/capabilities' })
    assert.equal(dataCaps.status, 200)
    assert.equal(dataCaps.body.channel, 'omnimux_social')
    const badCollect = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/data/collect-profile',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', profileUrl: 'http://127.0.0.1/private' },
    })
    assert.equal(badCollect.status, 400)
    const badPostCollect = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/data/collect-post',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'x', url: 'https://instagram.com/p/wrong' },
    })
    assert.equal(badPostCollect.status, 400)
    const ov = await http.dispatch({ method: 'GET', url: '/omnimux/social/overview' })
    assert.equal(ov.status, 200)
    assert.equal(ov.body.driver, 'pibrowse')

    const created = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'tiktok', handle: '@e2e_user', group: 'qa' },
    })
    assert.equal(created.status, 200)
    const accountId = created.body.account.id

    // Agent tool cannot toggle agent_usable (UI-Only lock)
    const agentAttempt = await registeredTools.get('social_accounts_manage').execute({
      action: 'update',
      accountId,
      agent_usable: true,
    })
    assert.equal(agentAttempt.ok, false)
    assert.equal(agentAttempt.error, 'account-permission-owner-only')

    // Direct UI endpoint toggles agent_usable on
    const uiToggle = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${accountId}/agent-usable`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { agent_usable: true },
    })
    assert.equal(uiToggle.status, 200)
    assert.equal(uiToggle.body.account.agent_usable, true)

    // Verify seam allows agent create_draft after uiToggle enabled agent_usable
    const seamDraft = await providedServices.get('omnimuxSocial').managePublish({
      action: 'create_draft',
      platform: 'tiktok',
      title: 'Seam Draft',
      accountIds: [accountId],
    })
    assert.equal(seamDraft.ok, true)

    const delOk = await http.dispatch({
      method: 'DELETE',
      url: `/omnimux/social/accounts/${accountId}`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { confirm: true },
    })
    assert.equal(delOk.status, 200)
  })

  it('renders real SocialStage DOM: SearchField live filters & clears, FilterBar uses 全部, keyboard card selection opens drawer, and tab switch works', async () => {
    const prevFetch = globalThis.fetch
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.includes('/risk/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            accounts: [
              {
                accountId: 'a1',
                handle: '@alpha_tt',
                platform: 'tiktok',
                exitKey: 'ip:198.51.100.8',
                stage: 'restricted',
                quota: { maxWritesPerHour: 0, maxWritesPerDay: 0, writesLastHour: 0, writesLastDay: 0 },
                recoveryProbesPassed: 1,
                recoveryProbesRequired: 3,
                lastFailureReason: 'risk_challenge',
              },
            ],
            activeBreakers: [{ exitKey: 'ip:198.51.100.8', reason: 'consecutive failures', openUntil: '2026-12-03T00:00:00Z' }],
            activeLocks: [],
            auditLog: [{ id: 'ra_1', type: 'circuit_breaker_opened', caller: 'system', reason: 'consecutive failures', at: '2026-12-02T22:00:00Z' }],
            summary: { active: 0, warming: 0, cooling: 0, restricted: 1, openBreakers: 1, activeLocks: 0 },
          }),
        }
      }
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true, path: '/mock/fury-agent' },
            core: { installed: false, path: null },
            widevine: { available: false },
            sidecar: { running: false, state: 'stopped' },
            mcp: { registered: false, liveToolsCount: 0, expectedToolsCount: 19 },
            paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
            team: { signedIn: false },
            accountStats: { accountsTotal: 2, loggedInAccounts: 1, agentUsableAccounts: 1, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            groups: ['us-ops', 'x-brand'],
            accounts: [
              { id: 'a1', platform: 'tiktok', handle: '@alpha_tt', group: 'us-ops', status: 'active', loginState: 'logged_in', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
              { id: 'a2', platform: 'x', handle: '@beta_x', group: 'x-brand', status: 'paused', loginState: 'needs_login', agent_usable: false, consistency: { level: 'warn', score: 75, checks: [] } },
            ],
          }),
        }
      }
      if (url.includes('/publish/records')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            records: [
              {
                id: 'pub_unc',
                platform: 'tiktok',
                title: 'Uncertain Sample Campaign',
                caption: 'Checking ambiguous submit lock',
                status: 'uncertain',
                media: [],
                tasks: [
                  { id: 'pt_1', accountId: 'a1', handle: '@alpha_tt', platform: 'tiktok', exitKey: 'ip:198.51.100.8', status: 'uncertain', message: 'Awaiting manual verification' },
                ],
              },
            ],
          }),
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => {
        root.render(h(SocialStage, { t: tZh, visible: true }))
      })
      await flushUi()

      // Both account cards render initially
      assert.equal(host.querySelectorAll('[data-account-id]').length, 2)

      // Filter dropdown triggers show dimension prefix + canonical "全部" (never 全部平台/全部分组/全部状态)
      const toolbarButtons = [...host.querySelectorAll('[role="toolbar"] button')].map((b) => (b.textContent || '').trim())
      assert.ok(toolbarButtons.some((txt) => txt.includes('全部')))
      assert.equal(toolbarButtons.some((txt) => txt.includes('全部平台') || txt.includes('全部分组') || txt.includes('全部状态')), false)

      // Typing into SearchField triggers onValueChange and filters live!
      const searchInput = host.querySelector(`input[placeholder="${zh.searchPlaceholder}"]`)
      assert.ok(searchInput, 'SearchField input must render inside FilterBar')
      const nativeSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
      await act(async () => {
        nativeSetter.call(searchInput, 'beta')
        searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await flushUi()
      const filteredCards = [...host.querySelectorAll('[data-account-id]')]
      assert.equal(filteredCards.length, 1)
      assert.equal(filteredCards[0].getAttribute('data-account-id'), 'a2')

      // Clearing search restores both cards
      await act(async () => {
        nativeSetter.call(searchInput, '')
        searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await flushUi()
      assert.equal(host.querySelectorAll('[data-account-id]').length, 2)

      // Card avoids invalid nested role="button", omits text details button, provides keyboard-accessible handle button, and opens drawer on card click
      const firstCard = host.querySelector('[data-account-id="a1"]')
      assert.equal(firstCard.getAttribute('role'), null)
      const inspectBtn = [...firstCard.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.inspectAction)
      assert.equal(inspectBtn, undefined, 'redundant text inspect button must be removed from account card')
      const handleBtn = firstCard.querySelector('button.omnimux-social-acc-handle')
      assert.ok(handleBtn, 'keyboard-accessible handle trigger must be present on account card')
      await act(async () => { firstCard.click() })
      await flushUi()
      const cardDrawer = document.querySelector('[role="dialog"]')
      assert.ok(cardDrawer && cardDrawer.textContent.includes(zh.inspectorTitle), 'clicking card must open AccountInspectorDrawer')
      const closeCardDrawerBtn = cardDrawer.querySelector(`button[aria-label="Close drawer"], button[aria-label="关闭抽屉"], button[aria-label="${zh.close}"]`)
      await act(async () => { closeCardDrawerBtn?.click() })
      await flushUi()

      // Switch to Publish tab and verify uncertain record blocks blind retry & shows manual verification
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes('内容发布'))
      assert.ok(publishTab)
      await act(async () => { publishTab.click() })
      await flushUi()
      assert.ok(host.textContent.includes(zh.pubAddDraft))
      assert.ok(host.textContent.includes('Uncertain Sample Campaign'))
      assert.ok(host.textContent.includes(zh.pubVerifyUncertain))
      assert.equal(host.textContent.includes(zh.pubRetry), false, 'uncertain task must NOT render Retry button')
      const pubToolbarText = host.querySelector('[role="toolbar"]')?.textContent || ''
      assert.ok(pubToolbarText.includes('全部'))

      // Click New Draft -> opens right slide-over account drawer -> select @alpha_tt -> confirm enters left-right compose workbench
      const newDraftBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.pubAddDraft))
      await act(async () => { newDraftBtn?.click() })
      await flushUi()
      const selectorCheckbox = document.querySelector('[data-account-drawer="true"] [data-account-id="a1"] input[type="checkbox"]')
      assert.ok(selectorCheckbox, 'slide-over account selector drawer must show @alpha_tt')
      await act(async () => { selectorCheckbox?.click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]')?.click() })
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-pub-accounts-rail [data-rail-account-id="a1"]'))
      assert.ok(document.body.textContent.includes(zh.pubFieldVisibility))
      assert.ok(document.body.textContent.includes(zh.pubHeadlessOn))
      assert.ok(document.body.textContent.includes(zh.pubNowBtn))
      const cancelDraftBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === zh.cancel)
      await act(async () => { cancelDraftBtn?.click() })
      await flushUi()

      // Open Add Account modal and verify Sign-In Import default mode + Cancel
      const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      await act(async () => { accountsTab?.click() })
      await flushUi()
      const addAccBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.addAccount))
      await act(async () => { addAccBtn?.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes(zh.tabLoginImport))
      assert.ok(document.body.textContent.includes(zh.tabManualCreate))
      assert.ok(document.body.textContent.includes(zh.startLogin))
      const cancelAddBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.cancel)
      await act(async () => { cancelAddBtn?.click() })
      await flushUi()

      // Switch to Risk Guard tab and verify 1/3 probe card, active breaker, audit log, & manualOverride reason requirement
      const riskTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes('风控守卫'))
      assert.ok(riskTab)
      await act(async () => { riskTab.click() })
      await flushUi()
      assert.ok(host.textContent.includes(zh.riskBreakersTitle))
      assert.ok(host.textContent.includes(zh.riskAccountsTitle))
      assert.ok(host.textContent.includes('1/3'))
      assert.ok(host.textContent.includes('触发出口熔断'))
      assert.ok(host.querySelector('[title="circuit_breaker_opened"]'))
      const overrideBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.riskManualOverride))
      assert.ok(overrideBtn)
      await act(async () => { overrideBtn.click() })
      await flushUi()
      const confirmOverrideBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes(zh.riskOverrideConfirm))
      assert.ok(confirmOverrideBtn)
      assert.equal(confirmOverrideBtn.disabled, true, 'manualOverride submit must stay disabled until non-empty audit reason')
      const cancelOverrideBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.cancel)
      await act(async () => { cancelOverrideBtn?.click() })
      await flushUi()

      // Switch to Runtime tab and verify localized labels without untranslated literals or unassigned binary path
      const runtimeTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes('运行环境'))
      assert.ok(runtimeTab)
      await act(async () => { runtimeTab.click() })
      await flushUi()
      assert.ok(host.textContent.includes(zh.widevineNotBundled))
      assert.ok(host.textContent.includes(zh.notInstalled))
      assert.equal(host.textContent.includes('Not Bundled'), false)
      assert.equal(host.textContent.includes('Extensions 0'), false)
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('satisfies Stage client contract constants, 4-char tab titles, zero middle-dot text, and built bundle output', async () => {
    assert.equal(SOCIAL_TAB_ID, 'omnimux-social:workbench')
    assert.equal(EXPLORE_ITEM_ID, 'social')
    assert.equal(SOCIAL_PLATFORMS.length, 10)
    assert.deepEqual(
      SOCIAL_PLATFORMS.map((p) => p.id),
      ['tiktok', 'x', 'youtube', 'instagram', 'facebook', 'douyin', 'xhs', 'kuaishou', 'wechat-channels', 'bilibili'],
    )
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    assert.equal(zh.tabAccounts.length, 4)
    assert.equal(zh.tabAccounts, '账号环境')
    assert.equal(zh.pubGoAccounts, '前往账号环境')
    assert.equal(zh.anaGoAccounts, '前往账号环境')
    assert.ok(zh.anaEmptyNoAccountsDesc.includes('账号环境'))
    assert.equal(zh.tabPublish.length, 4)
    assert.equal(zh.tabAnalytics.length, 4)
    assert.equal(zh.tabRisk.length, 4)
    assert.equal(zh.tabEnv.length, 4)
    assert.ok(STYLES.includes('.omx-stage-sticky'))
    assert.ok(STYLES.includes('.omx-stage-scroll'))
    assert.ok(STYLES.includes('.omnimux-social-filterbar'))
    for (const val of [...Object.values(zh), ...Object.values(en)]) {
      assert.equal(val.includes('·'), false, `unexpected middot in locale value: ${val}`)
    }
    const clientBundle = await readFile(join(here, '../../lib/client.js'), 'utf8')
    assert.ok(clientBundle.includes('id: "omnimux-social"'))
    assert.ok(clientBundle.includes('omnimux-social:workbench'))
    assert.ok(clientBundle.includes('账号环境') || clientBundle.includes('\\u8D26\\u53F7\\u73AF\\u5883'))
    assert.equal(clientBundle.includes('账号矩阵') || clientBundle.includes('\\u8D26\\u53F7\\u77E9\\u9635'), false)
  })
})
