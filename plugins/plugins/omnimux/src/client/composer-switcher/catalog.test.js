import assert from 'node:assert/strict'
import test from 'node:test'
import { en, zh } from '../locales.js'
import {
  buildAgentTabs,
  buildEffortChoices,
  filterTabModels,
  formatEffortLabel,
  resolveAuthChipModel,
  tabForProvider,
} from './catalog.js'
import { createComposerSwitcherStore } from './store.js'

const tZh = (key, params) => {
  let text = zh[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}

test('tabForProvider maps cloud, 7 local agents, and custom BYOK providers accurately', () => {
  assert.equal(tabForProvider('omnimux'), 'cloud')
  assert.equal(tabForProvider('deepseek-account'), 'cloud')
  assert.equal(tabForProvider('deepseek-official'), 'cloud')
  assert.equal(tabForProvider('openai-codex'), 'codex')
  assert.equal(tabForProvider('antigravity-cli'), 'antigravity')
  assert.equal(tabForProvider('anthropic'), 'claude')
  assert.equal(tabForProvider('kimi-coding'), 'kimi')
  assert.equal(tabForProvider('cursor-cli'), 'cursor')
  assert.equal(tabForProvider('grok-cli'), 'grok')
  assert.equal(tabForProvider('qwen-cli'), 'qwen')
  assert.equal(tabForProvider('custom-openrouter'), 'byok')
})

test('buildAgentTabs hides BYOK when empty, keeps rail order, and surfaces locked Codex models', () => {
  const baseGroups = [
    { id: 'omnimux', name: 'OmniMux', models: [{ id: 'gpt-5', name: 'GPT-5' }] },
    { id: 'openai-codex', name: 'Codex', models: [{ id: 'gpt-5.6-luna', name: 'GPT-5.6-Luna' }] },
  ]
  const agents = [
    {
      id: 'codex',
      name: 'Codex CLI',
      installed: true,
      version: 'codex-cli 0.168.0',
      cliUpdatePrompt: {
        agentId: 'codex',
        currentVersion: '0.168.0',
        requiredVersion: '0.177.3',
        lockedModels: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', minVersion: '0.177.3' }],
      },
    },
    { id: 'antigravity', name: 'Antigravity CLI', installed: true, version: 'agy 1.6.4' },
  ]

  const tabsWithoutByok = buildAgentTabs({ groups: baseGroups, agents, byokConfig: { providers: [] }, t: tZh })
  assert.equal(tabsWithoutByok.some((tab) => tab.id === 'byok'), false)
  assert.deepEqual(
    tabsWithoutByok.map((tab) => tab.id),
    ['cloud', 'codex', 'antigravity', 'claude', 'kimi', 'cursor', 'grok', 'qwen'],
  )
  const codexTab = tabsWithoutByok.find((tab) => tab.id === 'codex')
  assert.equal(codexTab.lockedModels.length, 1)
  assert.equal(codexTab.cliUpdatePrompt.requiredVersion, '0.177.3')

  const tabsWithByok = buildAgentTabs({
    groups: [...baseGroups, { id: 'custom-api', name: 'Custom', models: [{ id: 'm1', name: 'Custom M1' }] }],
    agents,
    t: tZh,
  })
  assert.equal(tabsWithByok.at(-1).id, 'byok')
  assert.equal(tabsWithByok.at(-1).models.length, 1)

  const search = filterTabModels(tabsWithByok, 'cloud', 'luna')
  assert.equal(search.searching, true)
  assert.deepEqual(search.models.map((m) => m.id), ['gpt-5.6-luna'])
})

test('buildEffortChoices respects OFF_HIDDEN_PROVIDERS and maps localized labels', () => {
  const reasoning = {
    defaultEffort: 'medium',
    efforts: [
      { id: 'off', name: 'Off' },
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'xhigh', name: 'Extra High' },
    ],
  }
  const hidden = buildEffortChoices('deepseek-account', reasoning, tZh)
  assert.deepEqual(hidden.map((c) => c.effort), ['low', 'medium', 'xhigh'])
  assert.equal(formatEffortLabel('xhigh', '', tZh), '极高')

  const shown = buildEffortChoices('antigravity-cli', reasoning, tZh)
  assert.deepEqual(shown.map((c) => c.effort), ['off', 'low', 'medium', 'xhigh'])
})

test('resolveAuthChipModel covers Antigravity 4 methods, Codex/Claude 3 methods, and hides others', () => {
  assert.equal(resolveAuthChipModel({ providerId: 'omnimux', t: tZh }), null)
  assert.equal(resolveAuthChipModel({ providerId: 'kimi-coding', t: tZh }), null)

  const agyChip = resolveAuthChipModel({
    providerId: 'antigravity-cli',
    agents: [{
      id: 'antigravity',
      installed: true,
      version: 'agy 1.6.4',
      auth: { state: 'signed-in' },
      authMethods: {
        binaryName: 'agy',
        version: 'v1.6.4',
        activeMethod: 'google-account',
        methods: [
          { id: 'google-account', detected: true },
          { id: 'gemini-enterprise', detected: false },
          { id: 'gemini-api-key', detected: false },
          { id: 'google-agent-platform', detected: true },
        ],
      },
    }],
    t: tZh,
  })
  assert.equal(agyChip.methods.length, 4)
  assert.equal(agyChip.runtimeLabel, '运行于：你的 agy v1.6.4')
  assert.equal(agyChip.methods[0].badge, '已检测')
  assert.equal(agyChip.methods[3].badge, '已检测')
  assert.equal(agyChip.runtimeLabel.includes('·'), false)

  const agyChipWithByok = resolveAuthChipModel({
    providerId: 'antigravity-cli',
    agents: [{
      id: 'antigravity',
      installed: true,
      version: 'agy 1.6.4',
      auth: { state: 'signed-in' },
    }],
    byokConfig: { providers: [{ provider: 'google', configured: true }] },
    t: tZh,
  })
  assert.equal(agyChipWithByok.methods[2].badge, '已检测')

  const codexChip = resolveAuthChipModel({
    providerId: 'openai-codex',
    agents: [{
      id: 'codex',
      installed: true,
      version: 'codex-cli 0.177.3',
      subscription: { connected: true, oauthMethods: ['browser'], cliImport: { importable: true } },
    }],
    byokConfig: { providers: [{ provider: 'openai', configured: true }] },
    t: tZh,
  })
  assert.equal(codexChip.methods.length, 3)
  assert.equal(codexChip.methods[0].badge, '已连接')
  assert.equal(codexChip.methods[1].badge, '已检测')
  assert.equal(codexChip.methods[2].badge, '已配置')
  assert.equal(codexChip.runtimeLabel, '运行于：你的 codex v0.177.3')

  const claudeChip = resolveAuthChipModel({
    providerId: 'anthropic',
    agents: [{
      id: 'claude',
      installed: true,
      version: '2.1.354 (Claude Code)',
      subscription: { connected: false, oauthMethods: ['browser'], cliImport: { importable: false } },
    }],
    t: tZh,
  })
  assert.equal(claudeChip.methods.length, 3)
  assert.equal(claudeChip.runtimeLabel, '运行于：你的 claude v2.1.354')
})

test('createComposerSwitcherStore deduplicates in-flight loads, updates, and manages staged switches', async () => {
  const calls = []
  let catalogRefreshed = 0
  const eventTarget = new EventTarget()
  const store = createComposerSwitcherStore({
    eventTarget,
    fetchApi: async (url, init) => {
      calls.push({ url, method: init?.method || 'GET', body: init?.body })
      if (url.startsWith('/omnimux/agents?')) {
        return { agents: [{ id: 'codex', installed: true, version: '0.168.0' }], updatingIds: [] }
      }
      if (url === '/omnimux/byok/config') return { providers: [] }
      if (url === '/omnimux/agents/update') return { ok: true, version: '0.177.3' }
      return { ok: true }
    },
  })

  const unsub = store.subscribe(() => {})
  await Promise.all([store.load(), store.load()])
  assert.equal(calls.filter((c) => c.url.startsWith('/omnimux/agents?')).length, 1)

  const upd = await store.runAgentUpdate('codex', { onCatalogRefresh: () => { catalogRefreshed++ } })
  assert.equal(upd.ok, true)
  assert.equal(catalogRefreshed, 1)
  assert.equal(calls.some((c) => c.url === '/omnimux/agents/update' && c.method === 'POST'), true)

  store.stageSwitch('s-1', { provider: 'antigravity-cli', model: 'gemini-neon', name: 'Gemini Neon' })
  assert.equal(store.getStaged('s-1')?.model, 'gemini-neon')
  store.clearStaged('s-1')
  assert.equal(store.getStaged('s-1'), null)

  eventTarget.dispatchEvent(new Event('omnimux:model-catalog-updated'))
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(calls.filter((c) => c.url.startsWith('/omnimux/agents?')).length >= 3)
  unsub()
  store.dispose()
})

test('composerSwitcher locale keys are symmetric between zh and en with zero middle dots', () => {
  const zhKeys = Object.keys(zh).filter((k) => k.startsWith('composerSwitcher.')).sort()
  const enKeys = Object.keys(en).filter((k) => k.startsWith('composerSwitcher.')).sort()
  assert.ok(zhKeys.length >= 40)
  assert.deepEqual(zhKeys, enKeys)
  for (const key of zhKeys) {
    assert.equal(zh[key].includes('·'), false, `zh ${key} contains forbidden middle dot`)
    assert.equal(en[key].includes('·'), false, `en ${key} contains forbidden middle dot`)
  }
})

test('store generation guard prevents stale load from overwriting newer load, and isolates busyActions', async () => {
  let resolveSlow
  let slowCalls = 0
  let releaseUpdate
  const store = createComposerSwitcherStore({
    fetchApi: async (url) => {
      if (url === '/omnimux/agents?models=cached') {
        slowCalls++
        return new Promise((resolve) => { resolveSlow = resolve })
      }
      if (url === '/omnimux/agents?refresh=1') {
        return { agents: [{ id: 'codex', version: '0.177.3' }], updatingIds: [] }
      }
      if (url === '/omnimux/byok/config') return { providers: [] }
      if (url === '/omnimux/agents/update') {
        await new Promise((resolve) => { releaseUpdate = resolve })
        return { ok: true }
      }
      if (url === '/omnimux/agents/login') return { ok: true }
      return { ok: true }
    },
  })

  const slowPromise = store.load({ cachedOnly: true })
  await store.load({ force: true, cachedOnly: false })
  resolveSlow({ agents: [{ id: 'codex', version: '0.100.0' }], updatingIds: [] })
  await slowPromise
  assert.equal(slowCalls, 1)
  assert.equal(store.getSnapshot().agents[0].version, '0.177.3')

  const updatePromise = store.runAgentUpdate('codex', { scope: 'popover' })
  const loginRes = await store.launchAgentLogin('antigravity', { scope: 'authChip' })
  assert.equal(loginRes.ok, true)
  assert.equal(store.getSnapshot().busyActions['update:codex'], true)
  assert.equal(store.getSnapshot().busyActions['login:antigravity'], undefined)
  assert.equal(store.getSnapshot().noticesByScope.authChip, 'terminal-login-launched')
  assert.equal(store.getSnapshot().noticesByScope.popover, '')

  releaseUpdate()
  await updatePromise
  assert.equal(Object.keys(store.getSnapshot().busyActions).length, 0)
  store.dispose()
})

test('store drives OAuth URL dedupe, hub events, submit, and cancel lifecycle cleanly', async () => {
  const opened = []
  const hubHandlers = new Map()
  const eventTarget = new EventTarget()
  eventTarget.__omnimuxHubEvents = {
    subscribe(type, cb) {
      hubHandlers.set(type, cb)
      return () => hubHandlers.delete(type)
    },
  }
  const calls = []
  const store = createComposerSwitcherStore({
    eventTarget,
    openUrl: (url) => opened.push(url),
    pollIntervalMs: 60_000,
    fetchApi: async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null })
      if (url === '/omnimux/agents/oauth/start') {
        return {
          ok: true,
          attemptId: 'att-1',
          agentId: 'codex',
          status: 'awaiting_user',
          cancellable: true,
          notice: { url: 'https://example.test/auth', code: 'ABCD-1234', message: 'Enter code' },
          pendingPrompt: { promptId: 'p-1', kind: 'secret', message: 'Callback' },
        }
      }
      if (url === '/omnimux/agents/oauth/submit') {
        return { ok: true, attemptId: 'att-1', agentId: 'codex', status: 'exchanging', cancellable: true }
      }
      if (url === '/omnimux/agents/oauth/cancel') {
        return { ok: true, cancelled: true }
      }
      if (url.startsWith('/omnimux/agents?')) {
        return { agents: [{ id: 'codex', version: '0.177.3' }], updatingIds: [] }
      }
      if (url === '/omnimux/byok/config') return { providers: [] }
      return { ok: true }
    },
  })

  const unsub = store.subscribe(() => {})
  let refreshed = 0
  await store.startAgentOAuth('codex', 'browser', { scope: 'authChip', onCatalogRefresh: () => { refreshed++ } })
  assert.deepEqual(opened, ['https://example.test/auth'])
  assert.equal(store.getSnapshot().oauthByAgent.codex?.notice?.code, 'ABCD-1234')

  // Duplicate event with same URL does not re-open browser tab
  hubHandlers.get('omnimux:agent-oauth:updated')?.({
    payload: {
      attemptId: 'att-1',
      agentId: 'codex',
      status: 'awaiting_user',
      notice: { url: 'https://example.test/auth', code: 'ABCD-1234' },
      pendingPrompt: { promptId: 'p-1', kind: 'secret', message: 'Callback' },
    },
  })
  assert.equal(opened.length, 1)

  await store.submitAgentOAuthPrompt('codex', 'code-xyz', { scope: 'authChip' })
  assert.equal(calls.some((c) => c.url === '/omnimux/agents/oauth/submit' && c.body.value === 'code-xyz'), true)

  hubHandlers.get('omnimux:agent-oauth:updated')?.({
    payload: { attemptId: 'att-1', agentId: 'codex', status: 'authorized', connected: true },
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(store.getSnapshot().oauthByAgent.codex, undefined)
  assert.equal(refreshed, 1)

  await store.startAgentOAuth('codex', 'browser', { scope: 'popover' })
  hubHandlers.get('omnimux:agent-oauth:updated')?.({
    payload: { attemptId: 'att-1', agentId: 'codex', status: 'failed', error: 'oauth-denied' },
  })
  assert.equal(store.getSnapshot().oauthByAgent.codex, undefined)
  assert.equal(store.getSnapshot().errorsByScope.popover, 'oauth-denied')

  await store.startAgentOAuth('codex', 'browser', { scope: 'popover' })
  await store.cancelAgentOAuth('codex', { scope: 'popover' })
  assert.equal(store.getSnapshot().oauthByAgent.codex, undefined)

  unsub()
  store.dispose()
})

test('store ignores stale in-flight OAuth status polls after cancel or supersede and binds late hub facade', async () => {
  const eventTarget = new EventTarget()
  const hubHandlers = new Map()
  let attemptSeq = 0
  let resolvePollA = null
  const store = createComposerSwitcherStore({
    eventTarget,
    openUrl: () => {},
    pollIntervalMs: 25,
    fetchApi: async (url) => {
      if (url === '/omnimux/agents/oauth/start') {
        attemptSeq++
        return {
          ok: true,
          attemptId: attemptSeq === 1 ? 'att-A' : 'att-B',
          agentId: 'codex',
          status: 'awaiting_user',
          cancellable: true,
          notice: { message: attemptSeq === 1 ? 'First' : 'Second', code: attemptSeq === 1 ? 'AAA' : 'BBB' },
        }
      }
      if (url.includes('attemptId=att-A')) {
        return new Promise((resolve) => { resolvePollA = resolve })
      }
      if (url === '/omnimux/agents/oauth/cancel') return { ok: true, cancelled: true }
      if (url.startsWith('/omnimux/agents?')) return { agents: [], updatingIds: [] }
      if (url === '/omnimux/byok/config') return { providers: [] }
      return { ok: true }
    },
  })

  // First subscribe before __omnimuxHubEvents is installed (simulates late connection inject).
  const unsub = store.subscribe(() => {})
  eventTarget.__omnimuxHubEvents = {
    subscribe(type, cb) {
      hubHandlers.set(type, cb)
      return () => hubHandlers.delete(type)
    },
  }

  await store.startAgentOAuth('codex', 'browser', { scope: 'popover' })
  assert.equal(hubHandlers.has('omnimux:agent-oauth:updated'), true, 'late hub facade must bind on startAgentOAuth')

  await new Promise((r) => setTimeout(r, 45))
  assert.equal(typeof resolvePollA, 'function', 'poll for att-A should be in flight')

  // Supersede att-A with att-B while att-A poll is still pending.
  await store.startAgentOAuth('codex', 'browser', { scope: 'popover' })
  assert.equal(store.getSnapshot().oauthByAgent.codex?.attemptId, 'att-B')

  // Late poll settlement for att-A must be ignored and must not overwrite att-B.
  resolvePollA({ attempt: { attemptId: 'att-A', agentId: 'codex', status: 'failed', error: 'stale-error' } })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(store.getSnapshot().oauthByAgent.codex?.attemptId, 'att-B')
  assert.equal(store.getSnapshot().errorsByScope.popover, '')

  await store.cancelAgentOAuth('codex', { scope: 'popover' })
  unsub()
  store.dispose()
})
