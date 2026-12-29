import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { after, describe, it } from 'node:test'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh } from './locales.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const esbuild = require('esbuild')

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

function loadRiskGuardTab(apiMock) {
  const entry = resolve(__dirname, 'RiskGuardTab.jsx')
  const source = readFileSync(entry, 'utf8')
  const built = esbuild.buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: 'jsx' },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'dsh-ui-kit', 'dsh-ui-kit/social-platforms', '@deepseek-ai/dsh-client-ui-primitives', './api.js'],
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
    DropdownSelect: ({ id, value, options = [], onChange, ...rest }) => h(
      'select',
      { id, value, onChange: (e) => onChange?.(e.target.value), ...rest },
      options.map((o) => h('option', { key: o.value, value: o.value }, o.label)),
    ),
    EmptyState: ({ title, description }) => h('div', { 'data-empty': 'true' }, title, description),
    FilterBar: ({ children }) => h('div', null, children),
    IconButton: ({ children, onClick, ...rest }) => h('button', { type: 'button', onClick, ...rest }, children),
    IconCheckOutline16: () => null,
    IconEllipsisOutline16: () => null,
    InputField: ({ id, label, value, onChange, placeholder, type = 'text', ...rest }) => h(
      'div',
      null,
      label ? h('label', { htmlFor: id }, label) : null,
      h('input', { id, type, value: value ?? '', placeholder, 'data-field-label': label || '', onChange, ...rest }),
    ),
    ModalDialog: ({ open, title, children, footer }) => (open
      ? h('div', { role: 'dialog', 'aria-label': title }, children, footer)
      : null),
    SearchField: ({ value, onChange, ...rest }) => h('input', { value: value ?? '', onChange, ...rest }),
  }
  const socialPlatformsMock = {
    EXTENDED_SOCIAL_PLATFORMS: ['x'],
    getPlatformMeta: (id) => ({ id: id || 'unknown', label: id || 'unknown', tone: 'neutral', color: '#000' }),
    getPlatformIconSpec: (id) => ({ id: id || 'unknown', badgeSurface: 'neutral', badgeBackground: '', vector: { viewBox: '0 0 16 16', elements: [] } }),
  }
  const primitivesMock = {
    Menu: ({ open, items = [], onSelect, anchor, children }) => h(
      'div',
      null,
      anchor,
      children,
      open ? h('div', { role: 'menu' }, items.filter((it) => it.type !== 'separator').map((item) => h('button', {
        key: item.id,
        type: 'button',
        role: 'menuitem',
        disabled: Boolean(item.disabled),
        onClick: () => onSelect?.(item.id),
      }, item.label))) : null,
    ),
  }
  const customRequire = (id) => {
    if (id === 'react') return React
    if (id === 'dsh-ui-kit') return kitMock
    if (id === 'dsh-ui-kit/social-platforms') return socialPlatformsMock
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesMock
    if (id === './api.js') return { api: apiMock }
    return require(id)
  }
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports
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

async function flushUi() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('RiskGuardTab modal numeric validation', () => {
  it('validates strict integer boundaries in parseStrictInt', () => {
    const { parseStrictInt } = loadRiskGuardTab({ getWarmDefaults: async () => ({ urls: [] }) })
    assert.equal(parseStrictInt('3', 3, 120), 3)
    assert.equal(parseStrictInt('120', 3, 120), 120)
    assert.equal(parseStrictInt(' 15 ', 3, 120), 15)
    for (const bad of ['', '  ', 'abc', '8.5', '-1', '2', '121', null, undefined]) {
      assert.equal(parseStrictInt(bad, 3, 120), null, `expected null for ${String(bad)}`)
    }
  })

  it('shows inline validation errors and clears them on edit in RiskGuardTab warmup and farm modals', async () => {
    const startWarmupCalls = []
    const createFarmCalls = []
    const { RiskGuardTab } = loadRiskGuardTab({
      getWarmDefaults: async () => ({ urls: [] }),
      startWarmup: async (body) => {
        startWarmupCalls.push(body)
        return { ok: true }
      },
      createFarm: async (body) => {
        createFarmCalls.push(body)
        return { ok: true }
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(h(RiskGuardTab, {
          riskOverview: { accounts: [], profiles: [{ id: 'p1', name: 'P1' }], warmupJobs: [], farms: [] },
          profiles: [{ id: 'p1', name: 'P1' }],
          t: (k) => zh[k] || k,
          notify: () => {},
          reloadAll: async () => {},
        }))
      })
      await flushUi()

      // Quick-warmup modal validation
      await act(async () => { container.querySelector('[data-risk-open-warmup-btn="true"]').click() })
      await flushUi()
      const dwellMin = container.querySelector(`[data-field-label="${zh.riskWarmupDwellMinLabel}"]`)
      const dwellMax = container.querySelector(`[data-field-label="${zh.riskWarmupDwellMaxLabel}"]`)
      const warmConfirm = () => findButton(container.querySelector('[role="dialog"]'), zh.riskWarmupConfirmBtn)

      for (const [minVal, maxVal] of [['abc', '25'], ['2', '25'], ['30', '10']]) {
        await act(async () => {
          setNativeValue(dwellMin, minVal)
          setNativeValue(dwellMax, maxVal)
        })
        await act(async () => { warmConfirm().click() })
        assert.equal(container.querySelector('[data-warmup-form-error="true"]')?.textContent, zh.riskWarmupDwellInvalid)
        assert.equal(startWarmupCalls.length, 0)
      }

      await act(async () => { setNativeValue(dwellMin, '10') })
      assert.equal(container.querySelector('[data-warmup-form-error="true"]'), null)

      await act(async () => { setNativeValue(dwellMax, '20') })
      await act(async () => { warmConfirm().click() })
      await flushUi()
      assert.equal(startWarmupCalls.length, 1)
      assert.deepEqual(startWarmupCalls[0].dwellSeconds, [10, 20])
      assert.equal(startWarmupCalls[0].confirm, true)

      // Multi-day farm modal validation
      await act(async () => { container.querySelector('[data-risk-open-farm-btn="true"]').click() })
      await flushUi()
      const daysInput = container.querySelector(`[data-field-label="${zh.riskFarmDaysLabel}"]`)
      const atOnceInput = container.querySelector(`[data-field-label="${zh.riskFarmAtOnceLabel}"]`)
      const sitesMinInput = container.querySelector(`[data-field-label="${zh.riskFarmSitesMinLabel}"]`)
      const sitesMaxInput = container.querySelector(`[data-field-label="${zh.riskFarmSitesMaxLabel}"]`)
      const farmConfirm = () => findButton(container.querySelector('[role="dialog"]'), zh.riskFarmConfirmBtn)

      for (const badDays of ['0', '91']) {
        await act(async () => { setNativeValue(daysInput, badDays) })
        await act(async () => { farmConfirm().click() })
        assert.equal(container.querySelector('[data-farm-form-error="true"]')?.textContent, zh.riskFarmDaysInvalid)
      }
      await act(async () => { setNativeValue(daysInput, '7') })
      assert.equal(container.querySelector('[data-farm-form-error="true"]'), null)

      await act(async () => { setNativeValue(atOnceInput, '7') })
      await act(async () => { farmConfirm().click() })
      assert.equal(container.querySelector('[data-farm-form-error="true"]')?.textContent, zh.riskFarmAtOnceInvalid)
      await act(async () => { setNativeValue(atOnceInput, '2') })
      assert.equal(container.querySelector('[data-farm-form-error="true"]'), null)

      await act(async () => {
        setNativeValue(sitesMinInput, '8')
        setNativeValue(sitesMaxInput, '4')
      })
      await act(async () => { farmConfirm().click() })
      assert.equal(container.querySelector('[data-farm-form-error="true"]')?.textContent, zh.riskFarmSitesInvalid)
      assert.equal(createFarmCalls.length, 0)

      await act(async () => {
        setNativeValue(sitesMinInput, '3')
        setNativeValue(sitesMaxInput, '6')
      })
      assert.equal(container.querySelector('[data-farm-form-error="true"]'), null)

      await act(async () => { farmConfirm().click() })
      await flushUi()
      assert.equal(createFarmCalls.length, 1)
      assert.equal(createFarmCalls[0].days, 7)
      assert.equal(createFarmCalls[0].atOnce, 2)
      assert.deepEqual(createFarmCalls[0].sitesPerDay, [3, 6])
      assert.equal(createFarmCalls[0].confirm, true)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
    }
  })
})
