import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { HUB_CSS } from '../styles.js'

const HERE = dirname(fileURLToPath(import.meta.url))

const HOST_DSW_TOKENS_CSS = `
:root {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-card-fill: #fafafa;
  --dsw-alias-card-fill-hover: #f5f5f5;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-layer-3: #f4f5f7;
  --dsw-alias-label-primary: #0f1115;
  --dsw-alias-label-secondary: #4e545f;
  --dsw-alias-label-tertiary: #606772;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.05);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.16);
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.10);
  --dsw-alias-interactive-bg-hover-danger: rgba(220, 38, 38, 0.07);
  --dsw-alias-state-error-primary: #dc2626;
  --dsw-alias-state-warn-label: #b45309;
  --dsw-alias-state-warn-primary: #d97706;
  --dsw-alias-state-warn-tertiary: rgba(217, 119, 6, 0.09);
  --dsw-alias-state-success-primary: #047857;
  --dsw-elevation-panel: 0 12px 32px rgba(15, 17, 21, 0.12);
  --dsw-focus-ring-color: rgba(15, 17, 21, 0.36);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-card-fill: #212123;
  --dsw-alias-card-fill-hover: #292929;
  --dsw-alias-bg-layer-1: #232324;
  --dsw-alias-bg-layer-2: #2c2c2e;
  --dsw-alias-bg-layer-3: #353638;
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.18);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-interactive-bg-hover-danger: rgba(248, 113, 113, 0.12);
  --dsw-alias-state-error-primary: #f87171;
  --dsw-alias-state-warn-label: #fbbf24;
  --dsw-alias-state-warn-primary: #f59e0b;
  --dsw-alias-state-warn-tertiary: rgba(251, 191, 36, 0.12);
  --dsw-alias-state-success-primary: #34d399;
  --dsw-elevation-panel: 0 14px 36px rgba(0, 0, 0, 0.48);
  --dsw-focus-ring-color: rgba(249, 250, 251, 0.48);
}
body {
  margin: 0;
  padding: 16px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
}
#probe-shell {
  max-width: 780px;
  margin: 0 auto;
}
`

const uiKitStubPlugin = {
  name: 'dsh-ui-kit-stub',
  setup(build) {
    build.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit-stub', namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `
        import React from 'react'
        export const Button = React.forwardRef(function Button({ variant = 'secondary', size = 'md', children, ...rest }, ref) {
          return React.createElement('button', { type: 'button', ref, 'data-variant': variant, 'data-size': size, ...rest }, children)
        })
      `,
      loader: 'js',
      resolveDir: HERE,
    }))
  },
}

const RUNTIME_BUNDLE = (await esbuild.build({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { TurnFailureRecoveryCard } from './TurnFailureRecoveryCard.jsx'
      import { FailedSendRecoveryBar } from './FailedSendRecoveryBar.jsx'
      import { zh } from '../locales.js'

      const t = (key, params) => {
        let text = zh[key] || key
        if (params) {
          for (const [k, v] of Object.entries(params)) {
            text = text.replace('{' + k + '}', String(v))
          }
        }
        return text
      }

      const dirSnapshot = {
        groups: [
          {
            id: 'omnimux',
            name: 'Official',
            models: [
              { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
              { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
              { id: 'gpt-5.2', name: 'GPT-5.2' },
              { id: 'deepseek-v3.2', name: 'DeepSeek V3.2' },
            ],
          },
          {
            id: 'openai-codex',
            name: 'Codex CLI',
            models: [{ id: 'codex-default', name: 'Codex CLI' }],
          },
        ],
      }

      window.__FR_PROBE = {
        React,
        createRoot,
        TurnFailureRecoveryCard,
        FailedSendRecoveryBar,
        zh,
        t,
        dirSnapshot,
        frameCss: ${JSON.stringify(`${HOST_DSW_TOKENS_CSS}\n${HUB_CSS}`)},
      }
    `,
    resolveDir: HERE,
    loader: 'js',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  plugins: [uiKitStubPlugin],
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'silent',
})).outputFiles[0].text.replace(/<\/script/gi, '<\\/script')

test('real Chromium: light desktop, dark popover/BYOK, and 390px narrow recovery views pass', () => {
  const styles = `${HOST_DSW_TOKENS_CSS}\n${HUB_CSS}`
  const report = runStyleDomProbe({
    name: 'failure-recovery-e2e',
    styles,
    viewportHeight: 920,
    waitForCompletion: true,
    html: `<div id="probe-shell"></div><script>${RUNTIME_BUNDLE}</script>`,
    measure: function measure() {
      const errors = []
      window.addEventListener('error', (e) => errors.push('ERR:' + (e.message || e.error)))
      const origErr = console.error
      console.error = (...args) => { errors.push('CE:' + args.map(String).join(' ')); origErr.apply(console, args) }
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const run = async () => {
        if (!window.__FR_PROBE) throw new Error('__FR_PROBE missing | errors=' + errors.join('; '))
        const { React, createRoot, TurnFailureRecoveryCard, FailedSendRecoveryBar, zh, t, dirSnapshot } = window.__FR_PROBE
        const shell = document.getElementById('probe-shell')
        const root = createRoot(shell)

        const selectCalls = []
        const retryCalls = []
        const directory = {
          load: async () => {},
          select: async (sel) => { selectCalls.push(sel); return { ok: true } },
          store: { subscribe: () => () => {}, getSnapshot: () => dirSnapshot },
        }

        const makeFetcher = (failure) => async (path, init) => {
          if (String(path).startsWith('/omnimux/session-failure')) {
            return { ok: true, json: async () => ({ ok: true, failure }) }
          }
          if (init && init.method === 'PUT') {
            return { ok: true, json: async () => ({ saved: true, revision: 4 }) }
          }
          return {
            ok: true,
            json: async () => ({
              revision: 3,
              providers: [{ provider: 'anthropic', endpoint: 'https://api.anthropic.com', models: { text: 'claude-sonnet-4-5' } }],
            }),
          }
        }

        // 1. Light desktop: historical collapsed row + rate_limit card + FailedSendRecoveryBar
        const rateLimitFetcher = makeFetcher({
          code: 'RATE_LIMIT',
          channelType: 'official',
          provider: 'omnimux',
          model: 'gemini-2.5-pro',
          status: 429,
          durationMs: 1400,
        })
        const wrapTurnError = (data) => ({
          key: 'turn-error:' + data.turn + ':' + data.seq,
          kind: 'turn-error',
          anchorSeq: data.seq,
          location: { kind: 'turn', turn: { turn: data.turn } },
          data: { kind: 'turn-error', ...data },
        })
        root.render(React.createElement('div', null,
          React.createElement(TurnFailureRecoveryCard, {
            node: wrapTurnError({ seq: 10, turn: 1, step: 0, message: 'timeout', code: 'TIMEOUT' }),
            sessionId: 's-light',
            useChat: (sel) => sel({ order: ['n1', 'n2'], nodes: new Map([['n1', { turn: 1 }], ['n2', { turn: 3 }]]) }),
            useProjection: () => null,
            t,
            fetcher: rateLimitFetcher,
          }),
          React.createElement(TurnFailureRecoveryCard, {
            node: wrapTurnError({ seq: 30, turn: 3, step: 0, message: 'rate limit', code: 'RATE_LIMIT' }),
            sessionId: 's-light',
            useChat: (sel) => sel({ order: ['n1', 'n2'], nodes: new Map([['n1', { turn: 1 }], ['n2', { turn: 3 }]]) }),
            useProjection: () => 30,
            t,
            fetcher: rateLimitFetcher,
            getModelDirectories: () => ({ directoryFor: () => directory }),
            retryTurn: async (sid, seq) => { retryCalls.push({ sid, seq }); return { ok: true } },
          }),
          React.createElement(FailedSendRecoveryBar, {
            sessionId: 's-light',
            useSession: (sel) => sel({ promptError: { op: 'send', error: { code: 'TRANSPORT', message: 'offline' } } }),
            useInput: (sel) => sel({ phase: 'plain' }),
            inputActions: { submit: () => {} },
            t,
            focusComposer: () => {},
          }),
        ))
        await wait(80)

        const light = {
          hasHist: Boolean(document.querySelector('[data-omx-fr-hist]')),
          hasCard: Boolean(document.querySelector('[data-omx-fr-card]')),
          hasCooldown: Boolean(document.querySelector('[data-omx-fr-cooldown]')),
          hasSendBar: Boolean(document.querySelector('[data-omx-fr-send-bar]')),
          altCount: document.querySelectorAll('[data-omx-alt-model]').length,
          hasMiddleDot: document.body.innerText.includes('\u00b7'),
          overflowX: document.documentElement.scrollWidth > window.innerWidth,
        }

        // Open MoreModelsPopover in dark mode and inspect solid opaque surface & zero backdrop-filter
        document.body.setAttribute('data-ds-dark-theme', '')
        const need = (el, name) => {
          if (!el) throw new Error('missing element: ' + name + ' | html=' + document.body.innerText.slice(0, 200) + ' | errors=' + errors.join(' || ').slice(0, 600))
          return el
        }
        const moreBtn = need([...document.querySelectorAll('button')].find((b) => b.textContent?.includes(zh['failureRecovery.moreModels'])), 'moreBtn')
        moreBtn.click()
        await wait(60)
        const dialog = need(document.body.querySelector('[role="dialog"]'), 'dialog')
        const dr = dialog.getBoundingClientRect()
        const ds = getComputedStyle(dialog)
        const darkPopover = {
          inViewport: dr.left >= 0 && dr.top >= 0 && dr.right <= window.innerWidth && dr.bottom <= window.innerHeight,
          bg: ds.backgroundColor,
          backdropFilter: ds.backdropFilter || ds.webkitBackdropFilter || 'none',
          failedDisabled: [...dialog.querySelectorAll('.omx-fr-popover-item')].filter((b) => b.disabled).length,
        }
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await wait(40)

        // Click recommended alternate model and confirm switch + retry
        document.querySelector('[data-omx-alt-model="omnimux/claude-sonnet-4-5"]').click()
        await wait(60)

        // 2. Dark mode BYOK form: verify duplicate primary button hidden + plaintext cleared on save
        const byokFetcher = makeFetcher({
          code: 'AUTH',
          channelType: 'byok',
          byokProvider: 'anthropic',
          provider: 'byok-anthropic',
          model: 'claude-sonnet-4-5',
          status: 401,
        })
        root.render(React.createElement(TurnFailureRecoveryCard, {
          node: wrapTurnError({ seq: 40, turn: 4, step: 0, message: 'invalid key', code: 'AUTH' }),
          sessionId: 's-byok',
          useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 4 }]]) }),
          useProjection: () => 40,
          t,
          fetcher: byokFetcher,
          retryTurn: async (sid, seq) => { retryCalls.push({ sid, seq }); return { ok: true } },
        }))
        await wait(80)
        const updateBtn = need([...document.querySelectorAll('button')].find((b) => b.textContent === zh['failureRecovery.byokAuthAction']), 'updateBtn')
        updateBtn.click()
        await wait(80)
        const formOpen = Boolean(document.querySelector('[data-omx-fr-byok-form]'))
        const duplicateBtnHidden = ![...document.querySelectorAll('button')].some((b) => b.textContent === zh['failureRecovery.byokAuthAction'])
        const keyInput = need(document.getElementById('omx-fr-byok-key'), 'keyInput')
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(keyInput, 'sk-e2e-temp-value')
        keyInput.dispatchEvent(new Event('input', { bubbles: true }))
        await wait(30)
        const saveBtn = need([...document.querySelectorAll('button')].find((b) => b.textContent === zh['failureRecovery.byokSaveRetry']), 'saveBtn')
        saveBtn.click()
        await wait(80)
        const byok = {
          formOpen,
          duplicateBtnHidden,
          inputRemovedOrCleared: !document.getElementById('omx-fr-byok-key') || document.getElementById('omx-fr-byok-key').value === '',
        }

        // 3. Narrow 390px iframe so @media (max-width: 640px) triggers genuinely in Chromium
        document.body.removeAttribute('data-ds-dark-theme')
        const styleText = window.__FR_PROBE.frameCss
        const iframe = document.createElement('iframe')
        iframe.style.width = '390px'
        iframe.style.height = '844px'
        iframe.style.border = '0'
        document.body.appendChild(iframe)
        const idoc = iframe.contentDocument
        idoc.open()
        idoc.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + styleText + '</style></head><body style="padding:12px"><div id="mroot"></div></body></html>')
        idoc.close()
        const mroot = createRoot(idoc.getElementById('mroot'))
        mroot.render(React.createElement('div', null,
          React.createElement(TurnFailureRecoveryCard, {
            node: wrapTurnError({ seq: 60, turn: 6, step: 0, message: 'rate limit', code: 'RATE_LIMIT' }),
            sessionId: 's-mobile',
            useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 6 }]]) }),
            useProjection: () => 60,
            t,
            fetcher: rateLimitFetcher,
            getModelDirectories: () => ({ directoryFor: () => directory }),
          }),
          React.createElement(FailedSendRecoveryBar, {
            sessionId: 's-mobile',
            useSession: (sel) => sel({ promptError: { op: 'send', error: { code: 'session/attachment-invalid', message: '单个文件超过 20 MB 上限' } } }),
            useInput: (sel) => sel({ phase: 'plain' }),
            inputActions: { submit: () => {} },
            t,
            focusComposer: () => {},
          }),
        ))
        await wait(80)
        const sendBar = idoc.querySelector('[data-omx-fr-send-bar]')
        const barButtons = [...idoc.querySelectorAll('.omx-fr-send-bar-btn')]
        const narrow = {
          scrollWidth: idoc.documentElement.scrollWidth,
          innerWidth: iframe.contentWindow.innerWidth,
          hasCooldown: Boolean(idoc.querySelector('[data-omx-fr-cooldown]')),
          sendBarHeight: Math.round(sendBar.getBoundingClientRect().height),
          buttonsVisibleIn390: barButtons.every((b) => {
            const r = b.getBoundingClientRect()
            return r.width > 0 && r.height > 0 && r.right <= 390
          }),
        }

        return { done: true, light, darkPopover, selectCalls, retryCalls, byok, narrow }
      }
      run().then(
        (res) => { document.title = 'RESULT:' + JSON.stringify(res) },
        (err) => { document.title = 'RESULT:' + JSON.stringify({ done: false, error: err && err.stack ? err.stack : String(err) }) },
      )
    },
  })

  assert.equal(report.done, true, report.error || 'probe did not complete')
  assert.equal(report.light.hasHist, true)
  assert.equal(report.light.hasCard, true)
  assert.equal(report.light.hasCooldown, true)
  assert.equal(report.light.hasSendBar, true)
  assert.equal(report.light.altCount, 3)
  assert.equal(report.light.hasMiddleDot, false)
  assert.equal(report.light.overflowX, false)

  assert.equal(report.darkPopover.inViewport, true)
  assert.notEqual(report.darkPopover.bg, 'rgba(0, 0, 0, 0)')
  assert.equal(report.darkPopover.backdropFilter, 'none')
  assert.equal(report.darkPopover.failedDisabled, 1)

  assert.deepEqual(report.selectCalls, [{ provider: 'omnimux', model: 'claude-sonnet-4-5' }])
  assert.equal(report.retryCalls.length, 2)

  assert.equal(report.byok.formOpen, true)
  assert.equal(report.byok.duplicateBtnHidden, true)
  assert.equal(report.byok.inputRemovedOrCleared, true)

  assert.ok(report.narrow.scrollWidth <= report.narrow.innerWidth, `narrow overflow: ${report.narrow.scrollWidth} > ${report.narrow.innerWidth}`)
  assert.equal(report.narrow.hasCooldown, true)
  assert.ok(report.narrow.sendBarHeight < 120, `send bar too tall at 390px: ${report.narrow.sendBarHeight}`)
  assert.equal(report.narrow.buttonsVisibleIn390, true)
})
