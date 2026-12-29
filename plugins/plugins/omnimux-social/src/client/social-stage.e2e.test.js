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
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'File', 'Blob', 'getComputedStyle',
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
    assert.equal(SOCIAL_TOOL_NAMES.length, 15)
    assert.equal(registeredTools.has('social_devices_manage'), true)
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_publish_manage'))
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_analytics'))
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_data_collect'))
    assert.ok(SOCIAL_TOOL_NAMES.includes('social_risk_manage'))
    for (const toolName of ['social_auto_scripts', 'social_auto_plans', 'social_auto_runs', 'social_auto_dicts']) {
      assert.ok(SOCIAL_TOOL_NAMES.includes(toolName), `missing ${toolName}`)
      assert.equal(registeredTools.has(toolName), true, `${toolName} not registered`)
    }
    assert.equal(typeof socialSeam.manageAutoScripts, 'function')
    assert.equal(typeof socialSeam.manageAutoPlans, 'function')
    assert.equal(typeof socialSeam.manageAutoRuns, 'function')
    assert.equal(typeof socialSeam.manageAutoDicts, 'function')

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
    const autoRunsSchema = registeredTools.get('social_auto_runs').parameters.properties
    for (const k of ['action', 'runId', 'scriptId', 'accountIds', 'params', 'stagger', 'retryPolicy', 'dry_run', 'confirm']) {
      assert.ok(k in autoRunsSchema, `social_auto_runs missing schema property "${k}"`)
    }
    const autoPlansSchema = registeredTools.get('social_auto_plans').parameters.properties
    for (const k of ['action', 'planId', 'name', 'scriptId', 'accountIds', 'schedule', 'stagger', 'confirm']) {
      assert.ok(k in autoPlansSchema, `social_auto_plans missing schema property "${k}"`)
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

      // Switch to 账号矩阵 space (default entry is now 内容排期)
      const accTabInit = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accTabInit)
      await act(async () => { accTabInit.click() })
      await flushUi()

      // Both account cards render initially
      assert.equal(host.querySelectorAll('[data-account-id]').length, 2)

      // Page header aligns with other workspace stages and omits top-right refresh/close buttons
      assert.equal(host.querySelector(`header button[aria-label="${zh.refresh}"]`), null)
      assert.equal(host.querySelector(`header button[aria-label="${zh.close}"]`), null)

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

      // Switch to Publish -> 发布记录 tab and verify uncertain record blocks blind retry & shows manual verification
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      assert.ok(publishTab)
      await act(async () => { publishTab.click() })
      await flushUi()
      const recordsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsTab)
      await act(async () => { recordsTab.click() })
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

      // Switch to 账号矩阵 -> 风控详情 and verify 1/3 probe card, active breaker, audit log, & manualOverride reason requirement
      const accountsTabRisk = [...host.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accountsTabRisk)
      await act(async () => { accountsTabRisk.click() })
      await flushUi()
      const riskTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubRisk))
      assert.ok(riskTab)
      await act(async () => { riskTab.click() })
      await flushUi()
      assert.ok(host.textContent.includes(zh.riskBreakersTitle))
      assert.ok(host.textContent.includes(zh.riskAccountsTitle))
      assert.ok(host.textContent.includes('1/3'))
      assert.ok(host.textContent.includes('触发出口熔断'))
      assert.ok(host.querySelector('[title="circuit_breaker_opened"]'))
      const riskMenuBtn = host.querySelector('[data-risk-card-menu="a1"]')
      assert.ok(riskMenuBtn)
      await act(async () => { riskMenuBtn.click() })
      await flushUi()
      const overrideBtn = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes(zh.riskManualOverride))
      assert.ok(overrideBtn)
      await act(async () => { overrideBtn.click() })
      await flushUi()
      const confirmOverrideBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes(zh.riskOverrideConfirm))
      assert.ok(confirmOverrideBtn)
      assert.equal(confirmOverrideBtn.disabled, true, 'manualOverride submit must stay disabled until non-empty audit reason')
      const cancelOverrideBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.cancel)
      await act(async () => { cancelOverrideBtn?.click() })
      await flushUi()

      // Switch to EnvSettingsDrawer and verify localized labels without untranslated literals or unassigned binary path
      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes(zh.widevineNotBundled))
      assert.ok(document.body.textContent.includes(zh.notInstalled))
      assert.equal(document.body.textContent.includes('Not Bundled'), false)
      assert.equal(document.body.textContent.includes('Extensions 0'), false)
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
    assert.equal(zh.tabAccounts, '账号矩阵')
    assert.equal(zh.accountsSubDevices.length, 4)
    assert.equal(zh.accountsSubDevices, '手机真机')
    assert.equal(zh.accountsSubRisk.length, 4)
    assert.equal(zh.accountsSubRisk, '风控详情')
    assert.equal(zh.envSettingsBtn.length, 4)
    assert.equal(zh.envSettingsBtn, '环境设置')
    assert.equal(zh.pubGoAccounts, '前往账号矩阵')
    assert.equal(zh.anaGoAccounts, '前往账号矩阵')
    assert.ok(zh.anaEmptyNoAccountsDesc.includes('账号矩阵'))
    assert.equal(zh.tabPublish.length, 4)
    assert.equal(zh.tabPublish, '内容排期')
    assert.equal(zh.tabAutomation.length, 4)
    assert.equal(zh.tabAutomation, '自动养号')
    assert.equal(zh.tabAnalytics.length, 4)
    assert.equal(zh.tabAnalytics, '增长复盘')
    assert.ok(STYLES.includes('.omx-stage-sticky'))
    assert.ok(STYLES.includes('.omx-stage-scroll'))
    assert.ok(STYLES.includes('.omnimux-social-filterbar'))
    for (const val of [...Object.values(zh), ...Object.values(en)]) {
      assert.equal(val.includes('·'), false, `unexpected middot in locale value: ${val}`)
    }
    const clientBundle = await readFile(join(here, '../../lib/client.js'), 'utf8')
    assert.ok(clientBundle.includes('id: "omnimux-social"'))
    assert.ok(clientBundle.includes('omnimux-social:workbench'))
    assert.ok(clientBundle.includes('账号矩阵') || clientBundle.includes('\\u8D26\\u53F7\\u77E9\\u9635'))
    assert.ok(clientBundle.includes('内容排期') || clientBundle.includes('\\u5185\\u5BB9\\u6392\\u671F'))
    assert.ok(clientBundle.includes('增长复盘') || clientBundle.includes('\\u589E\\u957F\\u590D\\u76D8'))
    assert.ok(clientBundle.includes('自动养号') || clientBundle.includes('\\u81EA\\u52A8\\u517B\\u53F7'))
    assert.ok(clientBundle.includes('环境设置') || clientBundle.includes('\\u73AF\\u5883\\u8BBE\\u7F6E'))
  })

  it('completes 添加素材 -> 资产库 picking, custom video cover persistence round-trip, and draft edit restoration in SocialStage + HTTP', async () => {
    const dir = await makeDir()
    const registeredTools = new Map()
    const mockCtx = {
      tools: {
        register: (def) => { registeredTools.set(def.name, def); return () => {} },
        list: () => [...registeredTools.values()],
      },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
      effect: () => {},
      provide: () => {},
    }
    const handle = apply(mockCtx, {
      releaseChannel: 'development',
      home: dir,
      dshHome: join(dir, 'dsh'),
    })
    const http = createHttpHandler(handle.dispatcher, mockCtx.logger)
    const accRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { platform: 'douyin', handle: '@dy_e2e_cover', profileId: 'p_dy_1' },
    })
    assert.equal(accRes.status, 200)
    const accId = accRes.body.account.id

    const vidUpload = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/media/upload',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      headers: { 'x-file-name': 'clip.mp4' },
      rawBody: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00]),
    })
    const covUpload = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/media/upload',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      headers: { 'x-file-name': 'cover.png' },
      rawBody: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    })
    assert.equal(vidUpload.status, 200)
    assert.equal(covUpload.status, 200)

    const httpDraftRes = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/publish/records',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {
        platform: 'douyin',
        mode: 'video',
        title: 'HTTP Cover Draft',
        caption: 'Round-trip body',
        accountIds: [accId],
        mediaHashes: [vidUpload.body.media.sha256],
        coverMode: 'custom',
        coverHash: covUpload.body.media.sha256,
      },
    })
    assert.equal(httpDraftRes.status, 200)
    assert.strictEqual(httpDraftRes.body.record.coverMode, 'custom')
    assert.strictEqual(httpDraftRes.body.record.cover?.sha256, covUpload.body.media.sha256)
    const getRec = await http.dispatch({ method: 'GET', url: `/omnimux/social/publish/records/${httpDraftRes.body.record.id}` })
    assert.strictEqual(getRec.body.record.cover?.sha256, covUpload.body.media.sha256)

    // UI E2E flow with stateful mock API + Asset Library
    const prevFetch = globalThis.fetch
    const savedRecords = []
    let nextUploadIdx = 0
    const videoSha = '1'.repeat(64)
    const coverSha = '2'.repeat(64)
    const stagedMap = new Map([
      [videoSha, { sha256: videoSha, kind: 'video', fileName: 'studio.mp4', bytes: 2048 }],
      [coverSha, { sha256: coverSha, kind: 'image', fileName: 'hero-cover.png', bytes: 1024 }],
    ])
    const setInput = (el, val) => {
      delete el.value
      el.value = val
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    }

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            agent: { installed: true },
            core: { installed: true },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            team: { signedIn: false },
            accountStats: { accountsTotal: 1, loggedInAccounts: 1, agentUsableAccounts: 1 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            groups: [],
            accounts: [{ id: 'acc_dy_e2e', platform: 'douyin', handle: '@dy_e2e', status: 'active', loginState: 'logged_in', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } }],
          }),
        }
      }
      if (url.includes('/omnimux/assets/library/preview')) {
        const isVid = url.includes('f_vid')
        return {
          ok: true,
          status: 200,
          blob: async () => new dom.window.Blob([isVid ? 'mp4' : 'png'], { type: isVid ? 'video/mp4' : 'image/png' }),
        }
      }
      if (url.includes('/omnimux/assets/library')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            assets: [
              { id: 'ast_v', name: 'E2E Video', type: 'scene', tags: ['Cut'], files: [{ id: 'f_vid', original_name: 'studio.mp4', real_path: '', kind: 'file', size: 2048, visible: true }] },
              { id: 'ast_i', name: 'E2E Cover', type: 'prop', tags: ['Poster'], files: [{ id: 'f_img', original_name: 'hero-cover.png', real_path: '', kind: 'file', size: 1024, visible: true }] },
            ],
          }),
        }
      }
      if (url.includes('/publish/media/upload')) {
        nextUploadIdx += 1
        const media = nextUploadIdx === 1 ? stagedMap.get(videoSha) : stagedMap.get(coverSha)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, media }) }
      }
      if (url.includes('/publish/records') && String(init.method || 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(init.body)
        const rec = {
          id: 'pub_e2e_cover',
          platform: body.platform,
          mode: body.mode,
          title: body.title,
          caption: body.caption || '',
          visibility: body.visibility,
          media: (body.mediaHashes || []).map((sha) => stagedMap.get(sha)).filter(Boolean),
          coverMode: body.coverMode,
          cover: body.coverHash ? stagedMap.get(body.coverHash) : null,
          status: 'draft',
          tasks: [{ id: 'pt_e2e', accountId: 'acc_dy_e2e', handle: '@dy_e2e', platform: 'douyin', status: 'draft' }],
        }
        savedRecords.unshift(rec)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, record: rec }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: savedRecords }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const pubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { pubTab.click() })
      await flushUi()
      const composeSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
      await act(async () => { composeSubTab.click() })
      await flushUi()

      // Open 添加素材 -> 资产库 and confirm E2E Video
      const addTrigger = host.querySelector('[data-add-media-trigger="true"]')
      assert.strictEqual(addTrigger?.textContent?.trim(), '添加素材')
      await act(async () => { addTrigger.click() })
      const libMenu = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === '本地资产库')
      await act(async () => { libMenu.click() })
      await flushUi()

      const vidCard = [...host.querySelectorAll('.omx-asset-pick-card, [role="checkbox"]')].find((el) => el.textContent.includes('E2E Video'))
      await act(async () => { vidCard.click() })
      const confirmVidBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      await act(async () => { confirmVidBtn.click() })
      await flushUi()

      // Switch to 自定义封面 -> pick E2E Cover from Asset Library
      const customModeBtn = host.querySelector('[data-cover-mode-option="custom"]')
      await act(async () => { customModeBtn.click() })
      const covLibBtn = host.querySelector('[data-cover-action="library"]')
      await act(async () => { covLibBtn.click() })
      await flushUi()

      const imgCard = [...host.querySelectorAll('.omx-asset-pick-card, [role="checkbox"]')].find((el) => el.textContent.includes('E2E Cover'))
      await act(async () => { imgCard.click() })
      const confirmCovBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      await act(async () => { confirmCovBtn.click() })
      await flushUi()
      assert.strictEqual(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'true')

      // Enter title and save draft -> verify persisted coverMode/coverHash -> inspect & edit draft back
      const titleInput = host.querySelector('#omx-pub-title')
      await act(async () => { setInput(titleInput, 'E2E Cover Title') })
      const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubSubmitCreate)
      assert.ok(saveBtn)
      await act(async () => { saveBtn.click() })
      await flushUi()

      assert.strictEqual(savedRecords.length, 1)
      assert.strictEqual(savedRecords[0].coverMode, 'custom')
      assert.strictEqual(savedRecords[0].cover?.sha256, coverSha)
      const listThumb = host.querySelector('img.omnimux-social-pub-thumb-media')
      assert.match(listThumb?.getAttribute('src') || '', new RegExp(coverSha))

      const editBtn = host.querySelector('[data-pub-edit-record]')
      assert.ok(editBtn)
      await act(async () => { editBtn.click() })
      await flushUi()
      assert.strictEqual(host.querySelector('[data-cover-mode-option="custom"]')?.getAttribute('data-active'), 'true')
      assert.strictEqual(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'true')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('cycles publish rail between empty state, drawer selection, per-account focus, and removal back to empty with unique CTA', async () => {
    const prevFetch = globalThis.fetch
    const accounts = [
      { id: 'acc_a', platform: 'tiktok', displayName: 'Alpha TT', handle: '@alpha', status: 'active', loginState: 'logged_in', agent_usable: true, consistency: { level: 'pass', score: 100 } },
      { id: 'acc_b', platform: 'xhs', displayName: 'Beta XHS', handle: '@beta', status: 'active', loginState: 'logged_in', agent_usable: true, consistency: { level: 'pass', score: 100 } },
    ]
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true, path: '/mock/fury-agent' },
            core: { installed: true, path: '/mock/chrome' },
            widevine: { available: false },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            accountStats: { accountsTotal: 2, loggedInAccounts: 2, agentUsableAccounts: 2, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts }) }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const pubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { pubTab.click() })
      await flushUi()
      const composeSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
      await act(async () => { composeSubTab.click() })
      await flushUi()

      // Dismiss initial drawer -> 0-account empty state with single CTA
      const initialDrawer = document.querySelector('[data-account-drawer="true"]')
      const cancelBtn = [...initialDrawer.closest('[role="dialog"]').querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelBtn.click() })
      await flushUi()
      assert.strictEqual(host.querySelectorAll('[data-open-account-drawer="true"]').length, 1)
      assert.strictEqual(host.querySelector('.omnimux-social-pub-batch-btn')?.getAttribute('data-active'), 'true')

      // Select both accounts -> count pill = 2, single CTA in header
      await act(async () => { host.querySelector('[data-open-account-drawer="true"]').click() })
      await flushUi()
      const drawer = document.querySelector('[data-account-drawer="true"]')
      await act(async () => {
        drawer.querySelector('[data-account-id="acc_a"] input[type="checkbox"]').click()
        drawer.querySelector('[data-account-id="acc_b"] input[type="checkbox"]').click()
      })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()
      assert.strictEqual(host.querySelectorAll('[data-open-account-drawer="true"]').length, 1)
      assert.strictEqual(host.querySelector('.omnimux-social-pub-rail-count')?.textContent?.trim(), '2')

      // Switch focus to acc_b -> batch button deactivates, acc_b activates
      await act(async () => { host.querySelector('[data-rail-account-id="acc_b"] .omnimux-social-pub-rail-select').click() })
      await flushUi()
      assert.strictEqual(host.querySelector('.omnimux-social-pub-batch-btn')?.getAttribute('data-active'), 'false')
      assert.strictEqual(host.querySelector('[data-rail-account-id="acc_b"]')?.getAttribute('data-active'), 'true')

      // Remove both accounts -> returns cleanly to batch + centered single-CTA empty state
      await act(async () => { host.querySelector('[data-remove-rail-account="acc_b"]').click() })
      await flushUi()
      assert.strictEqual(host.querySelector('.omnimux-social-pub-rail-count')?.textContent?.trim(), '1')
      assert.strictEqual(host.querySelector('.omnimux-social-pub-batch-btn')?.getAttribute('data-active'), 'true')
      await act(async () => { host.querySelector('[data-remove-rail-account="acc_a"]').click() })
      await flushUi()
      assert.strictEqual(host.querySelector('.omnimux-social-pub-rail-count'), null)
      assert.strictEqual(host.querySelectorAll('[data-open-account-drawer="true"]').length, 1)
      assert.ok(host.querySelector('.omnimux-social-pub-rail-empty-title'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('stages official cloud video and cloud cover into publish composer without saving to local asset library', async () => {
    const prevFetch = globalThis.fetch
    const cloudVideoSha = '9'.repeat(64)
    const cloudCoverSha = '8'.repeat(64)
    const stagedMap = new Map([
      [cloudVideoSha, { sha256: cloudVideoSha, kind: 'video', mimeType: 'video/mp4', bytes: 4096, fileName: 'Cloud Host Clip.mp4' }],
      [cloudCoverSha, { sha256: cloudCoverSha, kind: 'image', mimeType: 'image/jpeg', bytes: 2048, fileName: 'Cloud Cover Shot.jpg' }],
    ])
    const savedRecords = []
    const stageRequests = []
    let cloudSaveCalls = 0
    const setInput = (el, val) => {
      delete el.value
      el.value = val
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    }

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.includes('/omnimux/assets/cloud/save')) {
        cloudSaveCalls += 1
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true },
            core: { installed: true },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            team: { signedIn: false },
            accountStats: { accountsTotal: 1, loggedInAccounts: 1, agentUsableAccounts: 1 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            groups: [],
            accounts: [{ id: 'acc_dy_cloud', platform: 'douyin', handle: '@dy_cloud', status: 'active', loginState: 'logged_in', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } }],
          }),
        }
      }
      if (url.includes('/omnimux/assets/library')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, assets: [] }) }
      }
      if (url.includes('/omnimux/assets/cloud/search')) {
        const parsed = new URL(url, 'http://127.0.0.1')
        const mediaType = parsed.searchParams.get('media_type')
        if (mediaType === 'video') {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              total: 1,
              offset: 0,
              limit: 48,
              facets: { categories: [{ id: 'character', count: 1 }], subCategories: [{ id: 'female', count: 1 }] },
              items: [
                {
                  id: 'cloud_vid_1',
                  name: 'Cloud Host Clip',
                  category: 'character',
                  sub_categories: ['female'],
                  media_type: 'video',
                  description: 'Digital Host Video',
                  media_url: 'https://assets.omnimux.ai/v/host.mp4',
                  thumb_url: 'https://assets.omnimux.ai/t/host.webp',
                },
              ],
            }),
          }
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            total: 1,
            offset: 0,
            limit: 48,
            facets: { categories: [{ id: 'scene', count: 1 }], subCategories: [{ id: 'nature', count: 1 }] },
            items: [
              {
                id: 'cloud_img_1',
                name: 'Cloud Cover Shot',
                category: 'scene',
                sub_categories: ['nature'],
                media_type: 'image',
                description: 'Scenic Poster',
                media_url: 'https://assets.omnimux.ai/i/cover.jpg',
                thumb_url: 'https://assets.omnimux.ai/t/cover.webp',
              },
            ],
          }),
        }
      }
      if (url.includes('/publish/media/stage')) {
        const body = JSON.parse(init.body || '{}')
        stageRequests.push(body)
        const media = body.cloudAssetId === 'cloud_vid_1'
          ? stagedMap.get(cloudVideoSha)
          : stagedMap.get(cloudCoverSha)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, media }) }
      }
      if (url.includes('/publish/records') && String(init.method || 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(init.body)
        const rec = {
          id: 'pub_cloud_e2e',
          platform: body.platform,
          mode: body.mode,
          title: body.title,
          visibility: body.visibility,
          media: (body.mediaHashes || []).map((sha) => stagedMap.get(sha)).filter(Boolean),
          coverMode: body.coverMode,
          cover: body.coverHash ? stagedMap.get(body.coverHash) : null,
          status: 'draft',
          tasks: [{ id: 'pt_cloud_e2e', accountId: 'acc_dy_cloud', handle: '@dy_cloud', platform: 'douyin', status: 'draft' }],
        }
        savedRecords.unshift(rec)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, record: rec }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: savedRecords }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const pubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { pubTab.click() })
      await flushUi()
      const composeSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
      await act(async () => { composeSubTab.click() })
      await flushUi()

      // Open 添加素材 -> 云端资产库 (verify cloud scope activates immediately)
      const addTrigger = host.querySelector('[data-add-media-trigger="true"]')
      await act(async () => { addTrigger.click() })
      const cloudMenu = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === '云端资产库')
      assert.ok(cloudMenu)
      await act(async () => { cloudMenu.click() })
      await flushUi()

      assert.strictEqual(host.querySelector('[data-library-scope="cloud"]')?.getAttribute('data-active'), 'true')
      const cloudVidCard = [...host.querySelectorAll('[role="checkbox"]')].find((el) => el.textContent.includes('Cloud Host Clip'))
      assert.ok(cloudVidCard)
      await act(async () => { cloudVidCard.click() })
      const confirmVidBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      await act(async () => { confirmVidBtn.click() })
      await flushUi()

      assert.deepStrictEqual(stageRequests[0], { cloudAssetId: 'cloud_vid_1', kind: 'video' })

      // Cover: 自定义封面 -> 资产库 (defaults to local) -> switch to 云端资产 -> confirm cloud cover
      await act(async () => { host.querySelector('[data-cover-mode-option="custom"]').click() })
      await act(async () => { host.querySelector('[data-cover-action="library"]').click() })
      await flushUi()
      assert.strictEqual(host.querySelector('[data-library-scope="local"]')?.getAttribute('data-active'), 'true')

      await act(async () => { host.querySelector('[data-library-scope="cloud"]').click() })
      await flushUi()
      assert.strictEqual(host.querySelector('[data-library-scope="cloud"]')?.getAttribute('data-active'), 'true')

      const cloudImgCard = [...host.querySelectorAll('[role="checkbox"]')].find((el) => el.textContent.includes('Cloud Cover Shot'))
      assert.ok(cloudImgCard)
      await act(async () => { cloudImgCard.click() })
      const confirmCovBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      await act(async () => { confirmCovBtn.click() })
      await flushUi()

      assert.deepStrictEqual(stageRequests[1], { cloudAssetId: 'cloud_img_1', kind: 'image' })
      assert.strictEqual(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'true')

      const titleInput = host.querySelector('#omx-pub-title')
      await act(async () => { setInput(titleInput, 'Cloud E2E Draft') })
      const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubSubmitCreate)
      await act(async () => { saveBtn.click() })
      await flushUi()

      assert.strictEqual(cloudSaveCalls, 0, 'staging cloud assets must never write to local asset library')
      assert.strictEqual(savedRecords.length, 1)
      assert.strictEqual(savedRecords[0].cover?.sha256, cloudCoverSha)
      assert.strictEqual(savedRecords[0].media?.[0]?.sha256, cloudVideoSha)
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('Wave 1 UI: platform draft toggle + unsupported hint, active task progress + cancel, scoped clear modal, and paused/expired drawer guards', async () => {
    const prevFetch = globalThis.fetch
    const calls = { create: [], cancel: [], clear: [], resume: [] }
    const recordsState = [
      {
        id: 'pub_active_1',
        platform: 'douyin',
        mode: 'video',
        title: 'Uploading Clip',
        visibility: 'public',
        publishAction: 'publish',
        status: 'submitting',
        updatedAt: '2026-12-13T10:00:00.000Z',
        tasks: [{
          id: 'pt_active_1',
          accountId: 'acc_dy_ok',
          handle: '@dy_ok',
          platform: 'douyin',
          status: 'submitting',
          progress: { phase: 'uploading', percent: 62, detail: '12MB/20MB' },
        }],
      },
      {
        id: 'pub_draft_saved',
        platform: 'tiktok',
        mode: 'video',
        title: 'TikTok Creator Draft',
        visibility: 'public',
        publishAction: 'platform_draft',
        status: 'saved_to_platform_draft',
        updatedAt: '2026-12-13T09:50:00.000Z',
        tasks: [{ id: 'pt_draft_saved', accountId: 'acc_tt_ok', handle: '@tt_ok', platform: 'tiktok', status: 'saved_to_platform_draft' }],
      },
      {
        id: 'pub_uncertain_keep',
        platform: 'xhs',
        mode: 'image',
        title: 'Uncertain Item',
        visibility: 'public',
        status: 'uncertain',
        updatedAt: '2026-12-13T09:40:00.000Z',
        tasks: [{ id: 'pt_unc_1', accountId: 'acc_dy_ok', handle: '@dy_ok', platform: 'xhs', status: 'uncertain' }],
      },
    ]

    const setInput = (el, val) => {
      delete el.value
      el.value = val
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    }

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      const method = String(init.method || 'GET').toUpperCase()
      const body = typeof init.body === 'string' && init.body.trim().startsWith('{') ? JSON.parse(init.body) : {}
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true },
            core: { installed: true },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            team: { signedIn: false },
            accountStats: { accountsTotal: 3, loggedInAccounts: 1, agentUsableAccounts: 3 },
          }),
        }
      }
      if (url.includes('/accounts/acc_dy_paused') && method === 'PATCH') {
        calls.resume.push(body)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            groups: [],
            accounts: [
              { id: 'acc_dy_ok', platform: 'douyin', handle: '@dy_ok', displayName: 'DY Active', status: 'active', loginState: 'logged_in', profileId: 'p1', agent_usable: true },
              { id: 'acc_fb_ok', platform: 'facebook', handle: '@fb_ok', displayName: 'FB Active', status: 'active', loginState: 'logged_in', profileId: 'p2', agent_usable: true },
              { id: 'acc_dy_paused', platform: 'douyin', handle: '@dy_paused', displayName: 'DY Paused', status: 'paused', loginState: 'logged_in', profileId: 'p3', agent_usable: true },
            ],
          }),
        }
      }
      if (url.endsWith('/publish/records/clear-stats')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            stats: { total: 3, finished: 1, failed: 0, all_removable: 1, protectedActive: 1, protectedUncertain: 1 },
          }),
        }
      }
      if (url.endsWith('/publish/records/clear') && method === 'POST') {
        calls.clear.push(body)
        recordsState.splice(1, 1)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, removedCount: 1, remainingCount: recordsState.length }) }
      }
      if (url.includes('/publish/records/') && url.endsWith('/cancel') && method === 'POST') {
        calls.cancel.push(body)
        recordsState[0].status = 'cancelled'
        recordsState[0].tasks[0].status = 'cancelled'
        recordsState[0].tasks[0].progress = null
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, record: recordsState[0] }) }
      }
      if (url.includes('/omnimux/assets/library/preview')) {
        return {
          ok: true,
          status: 200,
          blob: async () => new dom.window.Blob(['mp4'], { type: 'video/mp4' }),
        }
      }
      if (url.includes('/omnimux/assets/library')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            assets: [
              { id: 'w1_vid_ast', name: 'Wave1 Video', type: 'scene', tags: [], files: [{ id: 'f_w1_vid', original_name: 'w1.mp4', real_path: '', kind: 'file', size: 2048, visible: true }] },
            ],
          }),
        }
      }
      if (url.includes('/publish/media/upload')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: { sha256: '7'.repeat(64), kind: 'video', mimeType: 'video/mp4', bytes: 2048, fileName: 'w1.mp4' },
          }),
        }
      }
      if (url.endsWith('/publish/records') && method === 'POST') {
        calls.create.push(body)
        const created = {
          id: `pub_created_${calls.create.length}`,
          platform: body.platform,
          mode: body.mode,
          title: body.title,
          visibility: body.visibility,
          publishAction: body.publishAction || 'publish',
          status: 'draft',
          tasks: (body.accountIds || []).map((id) => ({ id: `pt_${id}`, accountId: id, handle: `@${id}`, platform: body.platform, status: 'draft' })),
        }
        recordsState.unshift(created)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, record: created }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: recordsState }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const pubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { pubTab.click() })
      await flushUi()
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      await act(async () => { recordsSubTab.click() })
      await flushUi()

      // 1. Saved-to-platform-draft badge and progress bar rendered on records subtab
      assert.ok(host.textContent.includes(zh.pubStagePlatformDraft))
      const progNode = host.querySelector('[data-task-progress="pt_active_1"]')
      assert.ok(progNode)
      assert.ok(progNode.textContent.includes('62%'))

      // 2. Click Stop/Cancel on active uploading task
      const cancelBtn = host.querySelector('[data-cancel-task="pt_active_1"]')
      assert.ok(cancelBtn)
      assert.equal(cancelBtn.disabled, false)
      await act(async () => { cancelBtn.click() })
      await flushUi()
      assert.equal(calls.cancel.length, 1)
      assert.equal(calls.cancel[0].taskId, 'pt_active_1')

      // 3. Open Scoped Clear History modal and clear finished records
      await act(async () => { host.querySelector('[data-pub-clear-open="true"]').click() })
      await flushUi()
      assert.ok(host.querySelector('[data-pub-clear-modal="true"]'))
      assert.ok(host.textContent.includes('存疑锁定 1 条'))
      await act(async () => { host.querySelector('[data-pub-clear-confirm="true"]').click() })
      await flushUi()
      assert.equal(calls.clear.length, 1)
      assert.equal(calls.clear[0].scope, 'finished')
      assert.equal(calls.clear[0].confirm, true)

      // 4. Switch to Compose subtab -> Account Drawer (portaled onto document) -> check paused account is disabled & has quick Resume
      const composeSub = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
      await act(async () => { composeSub.click() })
      await flushUi()
      const drawer = document.querySelector('[data-account-drawer="true"]')
      assert.ok(drawer)
      const pausedRow = drawer.querySelector('[data-account-id="acc_dy_paused"]')
      assert.ok(pausedRow)
      assert.equal(pausedRow.getAttribute('data-disabled'), 'true')
      const resumeBtn = pausedRow.querySelector('[data-account-quick-action="resume"]')
      assert.ok(resumeBtn)

      // Select Douyin (draft supported) + Facebook (unsupported for creator draft), confirm
      await act(async () => {
        drawer.querySelector('[data-account-id="acc_dy_ok"] input').click()
        drawer.querySelector('[data-account-id="acc_fb_ok"] input').click()
      })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()

      // Switch Composer to save-to-platform-draft mode -> strictly blocks submit while Facebook is incompatible, then allows submit after per-account switch to direct publish
      await act(async () => { host.querySelector('[data-publish-action-option="platform_draft"]').click() })
      await flushUi()

      await act(async () => { host.querySelector('[data-add-media-trigger="true"]').click() })
      const localLibMenu = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === '本地资产库')
      await act(async () => { localLibMenu.click() })
      await flushUi()
      const vidCard = [...host.querySelectorAll('[role="checkbox"]')].find((el) => el.textContent.includes('Wave1 Video'))
      assert.ok(vidCard)
      await act(async () => { vidCard.click() })
      const confirmAddBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      await act(async () => { confirmAddBtn.click() })
      await flushUi()

      await act(async () => { setInput(host.querySelector('#omx-pub-title'), 'Wave1 Draft E2E') })
      const saveDraftBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubSubmitCreate)
      assert.equal(saveDraftBtn.disabled, true)

      const fbRailItem = host.querySelector('[data-rail-account-id="acc_fb_ok"]')
      assert.ok(fbRailItem?.textContent.includes(zh.pubIssueDraftUnsupported))
      await act(async () => { fbRailItem.querySelector('.omnimux-social-pub-rail-select').click() })
      await flushUi()

      const incompatibleNotice = host.querySelector('[data-draft-incompatible-notice="true"]')
      assert.ok(incompatibleNotice?.textContent.includes('Facebook'))
      await act(async () => { host.querySelector('[data-switch-account-action="publish"]').click() })
      await flushUi()

      const unlockedSubmitBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubSubmitCreate)
      assert.equal(unlockedSubmitBtn.disabled, false)
      await act(async () => { unlockedSubmitBtn.click() })
      await flushUi()

      const dyCall = calls.create.find((c) => c.platform === 'douyin')
      const fbCall = calls.create.find((c) => c.platform === 'facebook')
      assert.equal(dyCall?.publishAction, 'platform_draft')
      assert.equal(fbCall?.publishAction, 'publish')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
