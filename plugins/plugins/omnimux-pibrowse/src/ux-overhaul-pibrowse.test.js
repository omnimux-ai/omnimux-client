import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en, zh } from './client/locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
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

function loadModule(relPath) {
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

const { PibrowseStage } = loadModule('./client/PibrowseStage.jsx')
const makeTranslator = (dict) => (key) => (typeof dict[key] === 'string' ? dict[key] : key)
const tZh = makeTranslator(zh)
const tEn = makeTranslator(en)

function mount(element) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  return {
    host,
    close() {
      act(() => { root.unmount() })
      host.remove()
    },
  }
}

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  }
}

function makeMockFetch({ overviewOverrides = {}, onPost } = {}) {
  const calls = []
  const overview = {
    ok: true,
    upstream: { releaseTag: 'v0.5.5', chromiumVersion: '157.0.8103.39' },
    platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
    paths: { dataDir: '$DSH_HOME/omnimux/pibrowse/data', socketPath: '/tmp/pb.sock' },
    config: { agentPath: null, corePath: null, geoipPath: null },
    agent: { installed: true, source: 'managed', path: '/tmp/fury-agent' },
    core: { installed: true, source: 'managed', path: '/tmp/core' },
    widevine: { available: true },
    sidecar: { running: true, state: 'running', pid: 4321, recentLogs: [{ ts: '10:00', stream: 'info', message: 'ready' }] },
    installer: {
      agent: { status: 'idle', progress: null, error: null },
      core: { status: 'idle', progress: null, error: null },
    },
    mcp: { registered: true, mountedToolsCount: 19, expectedToolsCount: 19 },
    team: { signedIn: true, hasOrgKey: true, email: 'ops@example.com', role: 'admin', configuredServerUrl: 'https://team.example.com', verifyCode: 'ABCD-1234', keyGeneration: 2 },
    stats: { profilesTotal: 2, runningProfiles: 1, trashedProfiles: 1, proxiesTotal: 1, blocklistsTotal: 2, extensionsTotal: 1, mirrorActive: false },
    ...overviewOverrides,
  }

  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/omnimux\/pibrowse/, '')
    const method = String(init.method || 'GET').toUpperCase()
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ path, method, body })

    const custom = onPost?.({ path, method, body })
    if (custom) {
      return { ok: true, status: 200, text: async () => JSON.stringify(custom) }
    }

    if (method === 'GET' && path === '/overview') {
      return { ok: true, status: 200, text: async () => JSON.stringify(overview) }
    }
    if (method === 'GET' && path === '/profiles') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          profiles: [
            { id: 'pf-1', name: 'Shop-US-01', persona_id: 'win11-chrome', running: true, project_id: 'grp-1' },
            { id: 'pf-2', name: 'Shop-EU-02', persona_id: 'mac-chrome', running: false, project_id: 'grp-2' },
          ],
          trash: [
            { id: 'pf-old', name: 'Old-Profile', persona_id: 'linux', running: false },
          ],
          groups: [{ id: 'grp-1', name: 'US Ops' }, { id: 'grp-2', name: 'EU Ops' }],
        }),
      }
    }
    if (method === 'GET' && path === '/personas') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ personas: [{ id: 'win11-chrome', label: 'Win11 Chrome' }] }) }
    }
    if (method === 'GET' && path === '/proxies') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          proxies: [{ id: 'px-1', name: 'US Residential', scheme: 'socks5', host: '127.0.0.1', port: 1080, hasPassword: true, hasRotateUrl: true }],
          geoip: { configuredPath: null },
        }),
      }
    }
    if (method === 'GET' && path === '/blocklists') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ blocklists: ['allow-shop', 'ads-block'] }) }
    }
    if (method === 'GET' && path.startsWith('/blocklists/')) {
      const name = decodeURIComponent(path.split('/').pop())
      return { ok: true, status: 200, text: async () => JSON.stringify({ blocklist: { name, content: `@allow-only\n${name}.example.com` } }) }
    }
    if (method === 'GET' && path === '/extensions') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ extensions: [{ id: 'ext-1', name: 'Cookie Tool', version: '1.0' }] }) }
    }
    if (method === 'POST' && path === '/team/sync' && body?.action === 'list_projects') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ projects: [{ id: 'proj-1', name: 'Main Store' }] }) }
    }
    if (method === 'POST' && path === '/team/sync' && body?.action === 'list_profiles') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ profiles: [{ id: 'tp-1', name: 'Team Profile A', project_name: 'Main Store', key_generation: 2 }] }) }
    }
    if (method === 'POST' && path === '/team/sync' && body?.action === 'list_members') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ members: [{ id: 'm-1', email: 'alice@example.com', public_key: 'abc', verifyCode: '1111-2222' }] }) }
    }
    if (method === 'POST' && path === '/team/sync' && body?.action === 'audit_logs') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ events: [{ id: 'ev-1', created_at: '2026-12-01T10:00:00Z', actor: 'ops@example.com', action: 'launch', target_id: 'tp-1', detail: 'lock acquired' }] }) }
    }
    if (method === 'POST' && path === '/proxies/check') {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          result: {
            ok: true,
            exitIp: '203.0.113.5',
            stages: [{ stage: 'dns', ok: true, latencyMs: 12 }, { stage: 'tcp', ok: true, latencyMs: 45 }],
          },
        }),
      }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
  }
  return calls
}

function findButton(root, text) {
  return [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text || b.textContent.includes(text))
}

function findTab(root, label) {
  return [...root.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes(label))
}

describe('omnimux-pibrowse UX overhaul (Issue #432)', () => {
  it('renders complete English copy without CJK leakage across all 4 tabs and rejects middle dots', async () => {
    for (const [k, v] of [...Object.entries(zh), ...Object.entries(en)]) {
      assert.equal(v.includes('·'), false, `locale key ${k} contains middle dot`)
      assert.equal(/一键/.test(v), false, `locale key ${k} contains 一键`)
    }
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    for (const tabKey of ['tabProfiles', 'tabProxies', 'tabTeam', 'tabEnv']) {
      assert.ok(zh[tabKey].length <= 4, `${tabKey} exceeds 4 CJK chars: ${zh[tabKey]}`)
      assert.equal(/[与和]/.test(zh[tabKey]), false, `${tabKey} uses conjunction`)
    }

    makeMockFetch()
    const ui = mount(h(PibrowseStage, { t: tEn, visible: true }))
    await flushUi()

    for (const tabLabel of [en.tabProfiles, en.tabProxies, en.tabTeam, en.tabEnv]) {
      const tab = findTab(ui.host, tabLabel)
      assert.ok(tab, `missing tab ${tabLabel}`)
      await act(async () => { tab.click() })
      await flushUi()
      assert.equal(/[\u4e00-\u9fff]/.test(ui.host.textContent), false, `EN UI leaked CJK in ${tabLabel}: ${ui.host.textContent}`)
    }
    ui.close()
  })

  it('guards profile trash & identity reset via ConfirmModal, hides filters in Trash, empties trash, and resets empty filters', async () => {
    const calls = makeMockFetch()
    const ui = mount(h(PibrowseStage, { t: tZh, visible: true }))
    await flushUi()

    // Dimension placeholders render cleanly
    assert.ok(ui.host.textContent.includes(zh.filterGroupPlaceholder))
    assert.ok(ui.host.textContent.includes(zh.filterStatusPlaceholder))

    // Reset identity opens ConfirmModal before calling API
    const resetBtn = findButton(ui.host, zh.rerandomize)
    assert.ok(resetBtn)
    await act(async () => { resetBtn.click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/profiles/manage' && c.body?.action === 'rerandomize'), false)
    const dialog = ui.host.querySelector('[role="dialog"]')
    assert.ok(dialog)
    await act(async () => { findButton(dialog, zh.rerandomize).click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/profiles/manage' && c.body?.action === 'rerandomize'), true)

    // Move to Trash opens ConfirmModal before calling API
    const trashBtn = findButton(ui.host, zh.moveToTrash)
    await act(async () => { trashBtn.click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/profiles/manage' && c.body?.action === 'trash'), false)
    const trashDialog = ui.host.querySelector('[role="dialog"]')
    await act(async () => { findButton(trashDialog, zh.moveToTrash).click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/profiles/manage' && c.body?.action === 'trash'), true)

    // Switching to Trash hides group/status dropdowns + mirror button, shows Empty Trash
    await act(async () => { findButton(ui.host, zh.trashToggle).click() })
    await flushUi()
    assert.equal(Boolean(ui.host.querySelector(`[aria-label="${zh.filterGroupAria}"]`)), false)
    assert.equal(Boolean(findButton(ui.host, zh.mirrorStart)), false)
    const emptyTrashBtn = findButton(ui.host, zh.emptyTrash)
    assert.ok(emptyTrashBtn)
    await act(async () => { emptyTrashBtn.click() })
    await flushUi()
    const emptyDialog = ui.host.querySelector('[role="dialog"]')
    await act(async () => { findButton(emptyDialog, zh.emptyTrash).click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/profiles/manage' && c.body?.action === 'purge' && c.body?.confirm === true && c.body?.profileId === 'pf-old'), true)

    // Search with no match offers Reset Filters button
    const searchInput = ui.host.querySelector(`[aria-label="${zh.searchProfiles}"]`)
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    await act(async () => {
      setter.call(searchInput, 'no-such-profile-xyz')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      searchInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()
    const clearFilterBtn = findButton(ui.host, zh.resetFilters)
    assert.ok(clearFilterBtn)
    await act(async () => { clearFilterBtn.click() })
    await flushUi()
    assert.ok(ui.host.textContent.includes('Old-Profile'))

    ui.close()
  })

  it('guards unsaved blocklist edits, renders structured proxy diagnostics & audit table, and provides stopped-engine CTA', async () => {
    const calls = makeMockFetch()
    const ui = mount(h(PibrowseStage, { t: tZh, visible: true }))
    await flushUi()

    // Proxies & Rules tab
    await act(async () => { findTab(ui.host, zh.tabProxies).click() })
    await flushUi()

    // Dirty guard when creating new ruleset with modified textarea
    const textarea = ui.host.querySelector(`[aria-label="${zh.rulesContentAria}"]`)
    const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    await act(async () => {
      taSetter.call(textarea, '*.modified.example.com')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      textarea.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flushUi()
    await act(async () => { findButton(ui.host, zh.newBlocklist).click() })
    await flushUi()
    const discardDialog = ui.host.querySelector('[role="dialog"]')
    assert.ok(discardDialog)
    assert.ok(discardDialog.textContent.includes(zh.discardRulesTitle))
    await act(async () => { findButton(discardDialog, zh.cancel).click() })
    await flushUi()

    // Proxy Diagnose renders structured table + collapsed details
    await act(async () => { findButton(ui.host, zh.diagnoseProxy).click() })
    await flushUi()
    const diagDialog = ui.host.querySelector('[role="dialog"]')
    assert.ok(diagDialog)
    assert.ok(diagDialog.querySelector('table'))
    assert.ok(diagDialog.textContent.includes('203.0.113.5'))
    const diagDetails = diagDialog.querySelector('details')
    assert.ok(diagDetails)
    assert.equal(diagDetails.hasAttribute('open'), false)
    await act(async () => { findButton(diagDialog, zh.close).click() })
    await flushUi()

    // Extensions & Team tab -> structured Audit Log table
    await act(async () => { findTab(ui.host, zh.tabTeam).click() })
    await flushUi()
    await act(async () => { findButton(ui.host, zh.teamAudit).click() })
    await flushUi()
    const auditDialog = ui.host.querySelector('[role="dialog"]')
    assert.ok(auditDialog)
    assert.ok(auditDialog.querySelector('table'))
    assert.ok(auditDialog.textContent.includes('ops@example.com'))
    assert.equal(auditDialog.querySelector('details')?.hasAttribute('open'), false)
    ui.close()

    // Stopped-engine CTA check
    makeMockFetch({ overviewOverrides: { sidecar: { running: false, state: 'stopped' }, core: { installed: true } } })
    const stoppedUi = mount(h(PibrowseStage, { t: tZh, visible: true }))
    await flushUi()
    assert.ok(findButton(stoppedUi.host, zh.startSidecar))
    assert.equal(calls.length > 0, true)
    stoppedUi.close()
  })

  it('shows Cancel Download button ONLY while status === downloading and calls cancel_install', async () => {
    const calls = makeMockFetch({
      overviewOverrides: {
        core: { installed: false },
        installer: {
          agent: { status: 'idle', progress: null, error: null },
          core: { status: 'downloading', progress: { downloadedBytes: 1024, totalBytes: 4096, percent: 25 }, error: null },
        },
      },
    })
    const ui = mount(h(PibrowseStage, { t: tZh, visible: true }))
    await flushUi()

    const bannerCancelBtn = findButton(ui.host, zh.cancelDownload)
    assert.ok(bannerCancelBtn, 'setup banner must expose Cancel Download while status === downloading')
    await act(async () => { bannerCancelBtn.click() })
    await flushUi()
    assert.equal(
      calls.some((c) => c.path === '/runtime' && c.body?.action === 'cancel_install' && c.body?.target === 'core'),
      true,
    )
    ui.close()

    // Must NOT show Cancel Download during extracting
    makeMockFetch({
      overviewOverrides: {
        core: { installed: false },
        installer: {
          agent: { status: 'idle', progress: null, error: null },
          core: { status: 'extracting', progress: { downloadedBytes: 4096, totalBytes: 4096, percent: 100 }, error: null },
        },
      },
    })
    const extractingUi = mount(h(PibrowseStage, { t: tZh, visible: true }))
    await flushUi()
    assert.equal(Boolean(findButton(extractingUi.host, zh.cancelDownload)), false)
    extractingUi.close()

    // Must NOT show Cancel Download during IPC core download fallback
    makeMockFetch({
      overviewOverrides: {
        core: { installed: false },
        installer: {
          agent: { status: 'idle', progress: null, error: null },
          core: { status: 'idle', progress: null, error: null },
          ipcCoreDownload: { running: true, downloaded: 100, total: 1000 },
        },
      },
    })
    const ipcUi = mount(h(PibrowseStage, { t: tZh, visible: true }))
    await flushUi()
    assert.equal(Boolean(findButton(ipcUi.host, zh.cancelDownload)), false)
    ipcUi.close()
  })
})
