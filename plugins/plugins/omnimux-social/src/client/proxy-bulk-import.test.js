import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh } from './locales.js'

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

function loadRuntimeEnvTab(apiMock) {
  const entry = resolve(here, './RuntimeEnvTab.jsx')
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: 'jsx' },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'dsh-ui-kit', 'dsh-ui-kit/native-file-picker', './api.js'],
  })
  const mod = { exports: {} }
  const kitMock = {
    Badge: ({ children, variant }) => h('span', { 'data-badge': variant }, children),
    Button: ({ children, loading, disabled, onClick, type = 'button', staticScale: _s, ...rest }) => h('button', {
      type,
      disabled: Boolean(disabled || loading),
      onClick,
      ...rest,
    }, children),
    ConfirmModal: ({ open, title, message, onConfirm }) => (open
      ? h('div', { role: 'dialog', 'aria-label': title }, message, h('button', { onClick: onConfirm }, 'confirm'))
      : null),
    copyToClipboard: async () => true,
    DropdownSelect: ({ id, value, options = [], onChange, ...rest }) => h(
      'select',
      { id, value, onChange: (e) => onChange?.(e.target.value), ...rest },
      options.map((o) => h('option', { key: o.value, value: o.value }, o.label)),
    ),
    InputField: ({ id, label, value, onChange, onPaste, placeholder, type = 'text', ...rest }) => h(
      'div',
      null,
      label ? h('label', { htmlFor: id }, label) : null,
      h('input', { id, type, value: value ?? '', placeholder, onChange, onPaste, ...rest }),
    ),
    ModalDialog: ({ open, title, children, footer }) => (open
      ? h('div', { role: 'dialog', 'aria-label': title }, children, footer)
      : null),
  }
  const customRequire = (id) => {
    if (id === 'react') return React
    if (id === 'dsh-ui-kit') return kitMock
    if (id === 'dsh-ui-kit/native-file-picker') return { requestFilePicker: async () => ({ ok: false }) }
    if (id === './api.js') return { api: apiMock }
    return require(id)
  }
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports.RuntimeEnvTab
}

function setNativeValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  el.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function findButton(container, label) {
  return [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) || null
}

describe('RuntimeEnvTab smart proxy paste and bulk import UI', () => {
  it('auto-fills single proxy form from pasted curl command and previews/imports bulk proxies with dedup', async () => {
    const calls = []
    const apiMock = {
      parseProxies: async (body) => {
        calls.push({ op: 'parse', body })
        return {
          ok: true,
          items: [{ lineNumber: 1, preview: 'http://acct:***@203.0.113.11:8080', sameEndpointWarning: false }],
          duplicates: [{ lineNumber: 2, reason: 'batch_duplicate', key: 'http://203.0.113.11:8080|acct', preview: 'http://acct:***@203.0.113.11:8080' }],
          errors: [{ lineNumber: 3, rawPreview: 'bad-line', error: '未能识别代理主机和端口' }],
          summary: { total: 3, valid: 1, invalid: 1, duplicateInBatch: 1, duplicateExisting: 0 },
        }
      },
      importProxies: async (body) => {
        calls.push({ op: 'import', body })
        return { ok: true, importedCount: 1, skippedDuplicates: [], errors: [], proxies: [] }
      },
    }
    const RuntimeEnvTab = loadRuntimeEnvTab(apiMock)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const t = (key) => zh[key] || key
    let reloaded = 0

    try {
      await act(async () => {
        root.render(h(RuntimeEnvTab, {
          overview: {
            sidecar: { running: true, state: 'running' },
            platform: { prebuiltSupported: true, targetKey: 'darwin-arm64' },
            agent: { installed: true, path: '/mock/agent' },
            core: { installed: true, path: '/mock/core' },
            widevine: { available: false },
            mcp: { state: 'ready', liveToolsCount: 19, expectedToolsCount: 19 },
            config: { autoStartSidecar: false, publishUploadTimeoutSeconds: 600 },
            team: { signedIn: false },
          },
          profiles: [],
          proxies: [],
          blocklists: [],
          extensions: [],
          t,
          notify: () => {},
          reloadAll: async () => { reloaded += 1 },
        }))
      })

      // 1. Single proxy smart paste auto-fill
      await act(async () => {
        findButton(container, zh.addProxy).click()
      })
      const smartInput = container.querySelector(`input[aria-label="${zh.proxySmartPasteLabel}"]`)
      assert.ok(smartInput)
      await act(async () => {
        setNativeValue(smartInput, 'curl -U "user-region-us:myPass" -x "isp.example.com:10001" "https://ipinfo.io/json"')
      })
      await act(async () => {
        findButton(container, zh.proxySmartParseBtn).click()
      })
      assert.equal(container.querySelector(`input[aria-label="${zh.proxyHostLabel}"]`).value, 'isp.example.com')
      assert.equal(container.querySelector(`input[aria-label="${zh.proxyPortLabel}"]`).value, '10001')
      assert.equal(container.querySelector(`input[aria-label="${zh.proxyUserLabel}"]`).value, 'user-region-us')
      assert.equal(container.querySelector(`input[aria-label="${zh.proxyPassLabel}"]`).value, 'myPass')
      await act(async () => {
        findButton(container, zh.cancel).click()
      })

      // 2. Bulk import preview & confirm
      await act(async () => {
        findButton(container, zh.proxyBulkImportBtn).click()
      })
      const textarea = container.querySelector('textarea')
      assert.ok(textarea)
      await act(async () => {
        setNativeValue(textarea, '203.0.113.11:8080:acct:pw1\n203.0.113.11:8080:acct:pw1\nbad-line')
      })
      await act(async () => {
        findButton(container, zh.proxyBulkPreviewBtn).click()
      })
      const dialogEl = container.querySelector('[role="dialog"]')
      const previewEl = dialogEl.querySelector('.omnimux-social-proxy-preview-list')
      const summaryEl = dialogEl.querySelector('.omnimux-social-proxy-preview-summary')
      assert.ok(summaryEl.textContent.includes(zh.proxyBulkValidCount.replace('{n}', '1')))
      assert.ok(summaryEl.textContent.includes(zh.proxyBulkDupCount.replace('{n}', '1')))
      assert.ok(summaryEl.textContent.includes(zh.proxyBulkErrCount.replace('{n}', '1')))
      assert.equal(previewEl.textContent.includes('pw1'), false)

      await act(async () => {
        findButton(container, zh.proxyBulkConfirmBtn.replace('{n}', '1')).click()
      })
      assert.deepEqual(calls.map((c) => c.op), ['parse', 'import'])
      assert.equal(reloaded, 1)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
    }
  })
})
