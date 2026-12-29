import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import jsxRuntime from 'react/jsx-runtime'
import { createRoot } from 'react-dom/client'
import {
  APPROVAL_REQUESTED_EVENT,
  APPROVAL_RESOLVED_EVENT,
  OMNIMUX_APPROVAL_KIND,
  createInteractiveConfirmStore,
} from './store.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const here = dirname(fileURLToPath(import.meta.url))

function loadApprovalComposer() {
  const sourcePath = join(here, 'OmnimuxApprovalComposer.jsx')
  const source = readFileSync(sourcePath, 'utf8')
  const compiled = transformSync(source, {
    loader: 'jsx',
    format: 'cjs',
    target: 'node22',
    jsx: 'automatic',
    sourcefile: sourcePath,
  })
  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id === 'dsh-ui-kit/button') {
      return {
        Button: ({ variant, children, ...rest }) => React.createElement('button', { type: 'button', 'data-variant': variant, ...rest }, children),
      }
    }
    if (id === './store.js') {
      return { getGlobalInteractiveConfirmStore: () => null }
    }
    throw new Error(`unexpected import in OmnimuxApprovalComposer: ${id}`)
  }
  new Function('module', 'exports', 'require', compiled.code)(mod, mod.exports, fakeRequire)
  return mod.exports.OmnimuxApprovalComposer
}

function createFakeEventsClient() {
  const map = new Map()
  return {
    subscribe(type, cb) {
      if (!map.has(type)) map.set(type, new Set())
      map.get(type).add(cb)
      return () => map.get(type)?.delete(cb)
    },
    emit(type, payload) {
      for (const cb of map.get(type) || []) cb({ type, payload })
    },
  }
}

test('approval composer renders quotes, enforces remember visibility by risk, submits rejection guidance, and clears on resolve', async () => {
  const OmnimuxApprovalComposer = loadApprovalComposer()
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  globalThis.window = dom.window
  globalThis.document = dom.window.document

  const events = createFakeEventsClient()
  const fetchCalls = []
  const store = createInteractiveConfirmStore({
    eventsClient: events,
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null })
      return {
        ok: true,
        status: 200,
        async json() { return { ok: true, decision: 'deny', remembered: false } },
      }
    },
  })

  const published = new Map()
  const uiSession = {
    registerPendingInteraction(precedence) {
      assert.equal(precedence({}), 10)
      return (interaction) => {
        published.set(interaction.sessionId, interaction)
        return () => {
          if (published.get(interaction.sessionId) === interaction) {
            published.delete(interaction.sessionId)
          }
        }
      }
    },
  }
  const detachUi = store.attachUiSession(uiSession)

  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)

  try {
    // 1. Low-risk batch media cost shows remember checkbox
    await act(async () => {
      events.emit(APPROVAL_REQUESTED_EVENT, {
        id: 'req-batch-1',
        sessionId: 'sess-1',
        toolName: 'omnimux_video_submit',
        riskKind: 'media-cost',
        tone: 'warn',
        title: '确认批量视频生成费用',
        subtitle: '本次将一次性发起 4 个付费任务',
        specs: [{ label: '预估消耗', value: '480 积分', tone: 'warn' }],
        riskNote: '超过自动放行阈值',
        allowRemember: true,
        approveLabel: '批准执行',
        accountBalance: 1240,
        estimatedPoints: 480,
      })
    })
    assert.equal(published.get('sess-1')?.kind, OMNIMUX_APPROVAL_KIND)

    await act(async () => {
      root.render(React.createElement(OmnimuxApprovalComposer, {
        matched: published.get('sess-1'),
        store,
      }))
    })
    assert.ok(container.querySelector('input[type="checkbox"]'), 'batch media cost must show remember checkbox')
    assert.equal(container.textContent.includes('\u00b7'), false)
    assert.match(container.textContent, /1240 积分/)

    // Click Reject with guidance and submit
    const rejectBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '拒绝并提建议')
    assert.ok(rejectBtn)
    await act(async () => { rejectBtn.click() })
    const ta = container.querySelector('textarea')
    assert.ok(ta)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(ta, '先生成 1 条 720p 看效果')
      const propsKey = Object.keys(ta).find((k) => k.startsWith('__reactProps$'))
      if (propsKey && typeof ta[propsKey].onChange === 'function') {
        ta[propsKey].onChange({ target: ta })
      }
    })
    const sendRejectBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === '拒绝并回传修改意见')
    assert.ok(sendRejectBtn)
    await act(async () => { sendRejectBtn.click() })

    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, '/omnimux/approvals/req-batch-1/resolve')
    assert.deepEqual(fetchCalls[0].body, {
      decision: 'deny',
      guidance: '先生成 1 条 720p 看效果',
      rememberInSession: false,
    })
    assert.equal(published.has('sess-1'), false)

    // 2. Live publish hides remember checkbox strictly
    await act(async () => {
      events.emit(APPROVAL_REQUESTED_EVENT, {
        id: 'req-pub-1',
        sessionId: 'sess-1',
        toolName: 'omnimux_publish_create',
        riskKind: 'live-publish',
        tone: 'danger',
        title: '确认公开发布到社媒账号',
        specs: [{ label: '目标平台', value: 'tiktok_direct', tone: 'danger' }],
        riskNote: '强制关闭自动放行',
        allowRemember: false,
        approveLabel: '确认公开发布',
        approveDanger: true,
      })
    })
    await act(async () => {
      root.render(React.createElement(OmnimuxApprovalComposer, {
        matched: published.get('sess-1'),
        store,
      }))
    })
    assert.equal(container.querySelector('input[type="checkbox"]'), null, 'live publish must never render remember checkbox')
    assert.equal(container.textContent.includes('\u00b7'), false)

    await act(async () => {
      events.emit(APPROVAL_RESOLVED_EVENT, { id: 'req-pub-1', sessionId: 'sess-1', decision: 'cancel' })
    })
    assert.equal(published.has('sess-1'), false)
  } finally {
    await act(async () => { root.unmount() })
    detachUi()
    store.dispose()
    globalThis.window = prevWindow
    globalThis.document = prevDoc
  }
})
