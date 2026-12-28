import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { buildAutoRunsCsv, findNonEnglishKeywords, parseKeywordLines, shiftHHMM } from './automation/auto-utils.js'

const here = dirname(fileURLToPath(import.meta.url))

const PRIMITIVES_STUB_SOURCE = `
import React from 'react'
const h = React.createElement
export const Tooltip = ({ children }) => children
export const Input = (props) => h('input', props)
export const Modal = ({ open, title, description, children, footer }) => (
  open ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer) : null
)
export const Menu = ({ open, items = [], onSelect, anchor, children }) => h(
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
)
`

const STAGE_BUNDLE = (await build({
  absWorkingDir: here,
  stdin: {
    contents: `
      import React from 'react'
      import * as ReactDOMClient from 'react-dom/client'
      import { SocialStage } from './SocialStage.jsx'
      import { zh, en } from './locales.js'
      window.__OMX_AUTO_TEST = { React, ReactDOMClient, SocialStage, zh, en }
    `,
    resolveDir: here,
    loader: 'jsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'primitives-stub',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
          path: 'primitives-stub',
          namespace: 'primitives-stub',
        }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'primitives-stub' }, () => ({
          contents: PRIMITIVES_STUB_SOURCE,
          loader: 'jsx',
          resolveDir: here,
        }))
      },
    },
  ],
  logLevel: 'warning',
})).outputFiles[0].text

function setInputValue(dom, el, value) {
  const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  el.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

describe('Auto Ops UI pure helpers & end-to-end SocialStage flows', () => {
  it('handles keyword parsing, 20008 detection, +15m time shift, and CSV formula neutralization', () => {
    assert.deepEqual(parseKeywordLines(' skincare \n\ncoffee\nskincare '), ['skincare', 'coffee'])
    assert.deepEqual(findNonEnglishKeywords(['skincare', '护肤']), ['护肤'])
    assert.equal(shiftHHMM('23:50', 15), '00:05')
    assert.equal(shiftHHMM('09:30', 15), '09:45')

    const csv = buildAutoRunsCsv([
      {
        id: 'run_1',
        planId: '=SUM(A1)',
        scriptId: 'tiktok.warmup',
        trigger: 'schedule',
        status: 'succeeded',
        manualRetryCount: 0,
        tasks: [{ stats: { videosWatched: 12, likes: 4, collects: 2, follows: 1 }, errorCode: '' }],
        startedAt: '2026-12-20T09:00:00.000Z',
      },
    ])
    assert.ok(csv.includes("'=SUM(A1)"))
    assert.ok(csv.includes(',12,4,2,1,'))
  })

  it('navigates all 3 AutoOps subtabs, drawer preflight/+15m shift, dict modal, diagnosis takeover, and emits zero middot', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
      url: 'http://127.0.0.1/',
      runScripts: 'dangerously',
    })
    let root = null
    let React = null
    try {
      dom.window.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
      dom.window.cancelAnimationFrame = (id) => clearTimeout(id)
      dom.window.IS_REACT_ACT_ENVIRONMENT = true
      dom.window.MessageChannel = class {
        port1 = { onmessage: null }
        port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }
      }
    const plans = [
      {
        id: 'plan_seed_1',
        name: 'Morning Warmup',
        scriptId: 'tiktok.warmup',
        accountIds: ['acc_tk_1'],
        schedule: { type: 'daily', time: '09:30', timezone: 'Asia/Shanghai' },
        status: 'enabled',
        consecutiveAllFailedBatches: 1,
        circuitBreakerThreshold: 3,
        nextRunAt: '2026-12-21T01:30:00.000Z',
      },
    ]
    const dicts = [
      { id: 'dict_1', name: 'US Skincare', category: 'warmup_keyword', keywords: ['skincare', 'serum'] },
    ]
    const runs = [
      {
        id: 'run_auth_1',
        planId: 'plan_seed_1',
        scriptId: 'tiktok.warmup',
        trigger: 'schedule',
        status: 'needs_human_auth',
        manualRetryCount: 0,
        tasks: [
          {
            id: 't1',
            accountId: 'acc_tk_1',
            deviceId: 'dev_1',
            status: 'needs_human_auth',
            errorCode: '20133',
            errorMessage: '请先登录',
            stats: { videosWatched: 5, likes: 2, collects: 1, follows: 0 },
            logs: [{ ts: '2026-12-20T09:00:00.000Z', level: 'warn', stage: 'guard', message: '检测到登录提示' }],
          },
        ],
        startedAt: '2026-12-20T09:00:00.000Z',
      },
    ]
    const calls = []

    dom.window.fetch = async (url, opts = {}) => {
      const target = String(url)
      const method = String(opts.method || 'GET').toUpperCase()
      const body = opts.body ? JSON.parse(opts.body) : {}
      calls.push({ method, target, body })

      let payload = { ok: true }
      let status = 200
      if (target.includes('/overview')) {
        payload = { driver: 'pibrowse', sidecar: { running: true }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
      } else if (target.includes('/accounts')) {
        payload = {
          ok: true,
          accounts: [{ id: 'acc_tk_1', platform: 'tiktok', handle: '@us_beauty', runtimeKind: 'device', deviceId: 'dev_1', status: 'active', loginState: 'logged_in', agent_usable: true }],
          groups: [],
        }
      } else if (target.includes('/devices')) {
        payload = { ok: true, devices: [{ id: 'dev_1', name: 'iPhone 15', status: 'ready', wdaReady: true, transport: 'usb' }], toolchain: { supported: true } }
      } else if (target.includes('/publish/records')) {
        payload = { ok: true, records: [] }
      } else if (target.includes('/risk/overview')) {
        payload = { ok: true, overview: { summary: {}, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [] } }
      } else if (target.includes('/automation/scripts')) {
        payload = {
          ok: true,
          scripts: [{ id: 'tiktok.warmup', name: 'TikTok 自动养号', platform: 'tiktok', targetType: 'mobile', version: '1.0.0', description: '本地真机养号脚本' }],
          status: { scriptCount: 1, readyDeviceCount: 1, totalDeviceCount: 1, dictCount: dicts.length, scheduler: { running: true } },
        }
      } else if (target.includes('/automation/dicts')) {
        if (method === 'POST') {
          status = 201
          const created = { id: 'dict_new', ...body }
          dicts.push(created)
          payload = { ok: true, dict: created }
        } else {
          payload = { ok: true, dicts }
        }
      } else if (target.includes('/automation/plans/conflicts')) {
        payload = {
          ok: true,
          conflicts: body.schedule?.time === '09:30'
            ? [{ planId: 'plan_seed_1', planName: 'Morning Warmup', reason: '与启用计划时间重叠' }]
            : [],
        }
      } else if (target.includes('/automation/plans/plan_seed_1/pause')) {
        plans[0].status = 'paused'
        payload = { ok: true, plan: plans[0] }
      } else if (target.includes('/automation/plans')) {
        if (method === 'POST') {
          status = 201
          const created = { id: 'plan_new', ...body, status: 'enabled', consecutiveAllFailedBatches: 0, circuitBreakerThreshold: 3, nextRunAt: '2026-12-21T01:45:00.000Z' }
          plans.push(created)
          payload = { ok: true, plan: created, conflicts: [] }
        } else {
          payload = { ok: true, plans }
        }
      } else if (target.includes('/automation/runs')) {
        if (method === 'POST' && body.dryRun) {
          payload = { ok: true, dryRun: true, ready: true, preflightResults: [{ accountId: 'acc_tk_1', ok: true, checks: [] }] }
        } else {
          payload = { ok: true, runs, total: runs.length }
        }
      }
      return { ok: true, status, text: async () => JSON.stringify(payload) }
    }

    const scriptEl = dom.window.document.createElement('script')
    scriptEl.textContent = STAGE_BUNDLE
    dom.window.document.body.appendChild(scriptEl)

    const testApi = dom.window.__OMX_AUTO_TEST
    React = testApi.React
    const { ReactDOMClient, SocialStage, zh: dictZh } = testApi
    const mount = dom.window.document.getElementById('mount')
    root = ReactDOMClient.createRoot(mount)

    await React.act(async () => {
      root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
    })
    await React.act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    const topTabs = [...mount.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')]
    assert.equal(topTabs.length, 4)
    assert.ok(topTabs.some((el) => el.textContent.includes(dictZh.tabAccounts)), 'Accounts tab missing')
    const autoTab = topTabs.find((el) => el.textContent.includes(dictZh.tabAutomation))
    assert.ok(autoTab, 'Auto Ops tab missing')

    await React.act(async () => {
      autoTab.click()
      await new Promise((r) => setTimeout(r, 25))
    })

    assert.equal((mount.textContent || '').includes('·'), false, 'zero middot allowed')
    assert.ok(mount.textContent.includes('TikTok 自动养号'))
    assert.ok(mount.textContent.includes(dictZh.autoSchedulerActive))

    // Open Warmup Config Drawer, trigger preflight conflict, click +15m shift, and save plan
    const cfgBtn = [...mount.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoConfigureWarmup))
    await React.act(async () => {
      cfgBtn.click()
      await new Promise((r) => setTimeout(r, 15))
    })

    const preflightBtn = [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoWarmupPreflightBtn))
    await React.act(async () => {
      preflightBtn.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.ok(dom.window.document.querySelector('[data-auto-conflict="true"]'), 'conflict warning should appear')

    const shiftBtn = [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoWarmupShift15Btn))
    await React.act(async () => {
      shiftBtn.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(dom.window.document.querySelector('[data-auto-conflict="true"]'), null, 'conflict should clear after +15m shift')

    const planNameInput = dom.window.document.querySelector(`[aria-label="${dictZh.autoWarmupPlanNameLabel}"]`)
    await React.act(async () => {
      setInputValue(dom.window, planNameInput, 'Afternoon Warmup')
    })
    const savePlanBtn = [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoWarmupSubmitPlan))
    await React.act(async () => {
      savePlanBtn.click()
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.ok(calls.some((c) => c.method === 'POST' && c.target.endsWith('/automation/plans') && c.body.schedule?.time === '09:45'))

    // Pause seeded plan
    const seedRow = mount.querySelector('[data-plan-id="plan_seed_1"]')
    const pauseBtn = [...seedRow.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoPlanActionPause))
    await React.act(async () => {
      pauseBtn.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.ok(calls.some((c) => c.method === 'POST' && c.target.includes('/plan_seed_1/pause')))

    // Open Dict modal and create wordlist
    const dictBtn = [...mount.querySelectorAll('button')].find((b) => b.textContent.trim() === dictZh.autoDictsBtn)
    await React.act(async () => {
      dictBtn.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    await React.act(async () => {
      setInputValue(dom.window, dom.window.document.querySelector(`[aria-label="${dictZh.autoDictNameLabel}"]`), 'Coffee')
      setInputValue(dom.window, dom.window.document.querySelector('textarea.omnimux-social-auto-textarea'), 'latte\nespresso')
    })
    const saveDictBtn = [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoDictSaveBtn))
    await React.act(async () => {
      saveDictBtn.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.ok(calls.some((c) => c.method === 'POST' && c.target.endsWith('/automation/dicts')))

    const closeDictBtn = [...dom.window.document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === dictZh.close)
    await React.act(async () => {
      closeDictBtn?.click()
      await new Promise((r) => setTimeout(r, 10))
    })

    // Switch to Runs subtab and open diagnosis drawer -> Open Device Screen button visible
    const runsSubTab = [...mount.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(dictZh.autoSubTabRuns))
    await React.act(async () => {
      runsSubTab.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    assert.ok(mount.textContent.includes('浏览 5 / 赞 2 / 藏 1'))

    const diagBtn = [...mount.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoRunActionDiagnose))
    await React.act(async () => {
      diagBtn.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    const visibleBodyText = [...dom.window.document.body.children]
      .filter((el) => el.tagName !== 'SCRIPT' && el.tagName !== 'STYLE')
      .map((el) => el.textContent || '')
      .join(' ')
    assert.ok(visibleBodyText.includes(dictZh.autoDiagOpenScreenBtn))
    assert.ok(visibleBodyText.includes(dictZh.autoDiagResumeAuthBtn))
    assert.equal(visibleBodyText.includes('·'), false)
    } finally {
      if (root && React) {
        await React.act(async () => {
          root.unmount()
        })
      }
      dom.window.close()
    }
  })

  it('validates empty runAtLocal only in scheduled mode and skips hidden schedule validation in immediate mode', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
      url: 'http://127.0.0.1/',
      runScripts: 'dangerously',
    })
    let root = null
    let React = null
    try {
      dom.window.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
      dom.window.cancelAnimationFrame = (id) => clearTimeout(id)
      dom.window.IS_REACT_ACT_ENVIRONMENT = true
      dom.window.MessageChannel = class {
        port1 = { onmessage: null }
        port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }
      }
      const calls = []
      dom.window.fetch = async (url, opts = {}) => {
        const target = String(url)
        const method = String(opts.method || 'GET').toUpperCase()
        const body = opts.body ? JSON.parse(opts.body) : {}
        calls.push({ method, target, body })
        let payload = { ok: true }
        let status = 200
        if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: true }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = {
            ok: true,
            accounts: [{ id: 'acc_tk_1', platform: 'tiktok', handle: '@us_beauty', runtimeKind: 'device', deviceId: 'dev_1', status: 'active', loginState: 'logged_in', agent_usable: true }],
            groups: [],
          }
        } else if (target.includes('/devices')) {
          payload = { ok: true, devices: [{ id: 'dev_1', name: 'iPhone 15', status: 'ready', wdaReady: true, transport: 'usb' }], toolchain: { supported: true } }
        } else if (target.includes('/automation/scripts')) {
          payload = {
            ok: true,
            scripts: [{ id: 'tiktok.warmup', name: 'TikTok 自动养号', version: '1.0.0', platform: 'tiktok', targetType: 'mobile', description: 'warmup', tags: [], paramSchema: { type: 'object', properties: {} } }],
            status: { scriptCount: 1, readyDeviceCount: 1, dictCount: 0, enabledPlanCount: 0, scheduler: { running: true } },
          }
        } else if (target.includes('/automation/dicts')) {
          payload = { ok: true, dicts: [] }
        } else if (target.includes('/automation/plans')) {
          payload = { ok: true, plans: [] }
        } else if (target.includes('/automation/runs')) {
          if (method === 'POST') {
            status = 202
            payload = { ok: true, run: { id: 'run_imm_1', status: 'queued', tasks: [] } }
          } else {
            payload = { ok: true, runs: [], total: 0 }
          }
        }
        return { ok: true, status, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)

      const testApi = dom.window.__OMX_AUTO_TEST
      React = testApi.React
      const { ReactDOMClient, SocialStage, zh: dictZh } = testApi
      const zhMap = new Map(Object.entries(dictZh))
      const mount = dom.window.document.getElementById('mount')
      root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => zhMap.get(k) || k, visible: true }))
      })
      await React.act(async () => {
        await new Promise((r) => setTimeout(r, 20))
      })

      const autoTab = [...mount.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(dictZh.tabAutomation))
      await React.act(async () => {
        autoTab.click()
        await new Promise((r) => setTimeout(r, 25))
      })

      const cfgBtn = [...mount.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoConfigureWarmup))
      await React.act(async () => {
        cfgBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      const doc = dom.window.document
      const freqTrigger = doc.querySelector(`[aria-label="${dictZh.autoWarmupFreqLabel}"]`)
      assert.ok(freqTrigger, 'frequency dropdown trigger missing')
      await React.act(async () => {
        freqTrigger.click()
      })
      const onceOption = [...doc.querySelectorAll('[role="menuitem"]')].find((el) =>
        el.textContent.includes(dictZh.autoWarmupFreqOnce),
      )
      assert.ok(onceOption, 'once frequency menuitem missing')
      await React.act(async () => {
        onceOption.click()
      })

      const runAtInput = doc.querySelector(`[aria-label="${dictZh.autoWarmupDateTimeLabel}"]`)
      assert.ok(runAtInput, 'datetime-local input missing')
      await React.act(async () => {
        setInputValue(dom.window, runAtInput, '')
        setInputValue(dom.window, doc.querySelector(`[aria-label="${dictZh.autoWarmupPlanNameLabel}"]`), 'Once Schedule')
      })

      const savePlanBtn = [...doc.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.autoWarmupSubmitPlan))
      await React.act(async () => {
        savePlanBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      assert.ok(doc.body.textContent.includes(dictZh.autoWarmupInvalidRunAt), 'expected autoWarmupInvalidRunAt in scheduled mode')
      assert.equal(calls.some((c) => c.method === 'POST' && c.target.endsWith('/automation/plans')), false)

      const immTab = [...doc.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(dictZh.autoWarmupRunOnce))
      assert.ok(immTab, 'immediate run mode tab missing')
      await React.act(async () => {
        immTab.click()
        await new Promise((r) => setTimeout(r, 15))
      })

      const submitImmBtn = [...doc.querySelectorAll('button')].find((b) => b.textContent.trim() === dictZh.autoWarmupSubmitRun)
      assert.ok(submitImmBtn, 'immediate submit button missing')
      await React.act(async () => {
        submitImmBtn.click()
        await new Promise((r) => setTimeout(r, 25))
      })

      assert.ok(
        calls.some((c) => c.method === 'POST' && c.target.endsWith('/automation/runs') && c.body.confirm === true),
        'immediate run should submit even when hidden runAtLocal is empty',
      )
    } finally {
      if (root && React) {
        await React.act(async () => {
          root.unmount()
        })
      }
      dom.window.close()
    }
  })
})
