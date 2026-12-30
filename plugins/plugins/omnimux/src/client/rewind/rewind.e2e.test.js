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
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-layer-3: #f4f5f7;
  --dsw-alias-label-primary: #0f1115;
  --dsw-alias-label-secondary: #4e545f;
  --dsw-alias-label-tertiary: #606772;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.12);
  --dsw-alias-brand-primary: #2563eb;
  --dsw-alias-interactive-bg-hover-danger: rgba(220, 38, 38, 0.08);
  --dsw-alias-state-error-primary: #dc2626;
  --dsw-alias-state-warn-label: #b45309;
  --dsw-alias-state-warn-primary: #d97706;
  --dsw-alias-state-warn-tertiary: rgba(217, 119, 6, 0.09);
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-bg-layer-1: #232324;
  --dsw-alias-bg-layer-2: #2c2c2e;
  --dsw-alias-bg-layer-3: #353638;
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-brand-primary: #4b84ff;
  --dsw-alias-interactive-bg-hover-danger: rgba(248, 113, 113, 0.12);
  --dsw-alias-state-error-primary: #f87171;
  --dsw-alias-state-warn-label: #fbbf24;
  --dsw-alias-state-warn-primary: #f59e0b;
  --dsw-alias-state-warn-tertiary: rgba(251, 191, 36, 0.12);
}
body {
  margin: 0;
  padding: 16px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
}
.probe-modal {
  max-width: 480px;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 16px;
  padding: 18px;
}
`

const uiKitStubPlugin = {
  name: 'dsh-ui-kit-stub',
  setup(build) {
    build.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit-stub', namespace: 'stub' }))
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `
        import React from 'react'
        export const Button = React.forwardRef(function Button({ variant = 'secondary', size = 'md', loading, disabled, children, ...rest }, ref) {
          return React.createElement('button', { type: 'button', ref, disabled: Boolean(disabled || loading), 'data-variant': variant, ...rest }, children)
        })
        export const Badge = ({ children, ...rest }) => React.createElement('span', { 'data-badge': '', ...rest }, children)
        export const Switch = ({ checked, onChange, disabled, size: _s, ...rest }) =>
          React.createElement('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': String(Boolean(checked)),
            disabled: Boolean(disabled),
            onClick: () => { if (!disabled) onChange?.(!checked) },
            ...rest,
          })
        export const ModalDialog = ({ open, title, footer, children, className }) =>
          open
            ? React.createElement('div', { role: 'dialog', className: 'probe-modal ' + (className || '') },
                React.createElement('h2', { style: { margin: '0 0 10px', fontSize: '16px' } }, title),
                children,
                React.createElement('div', { style: { marginTop: '14px' } }, footer))
            : null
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
      import { RewindConfirmDialog } from './RewindConfirmDialog.jsx'
      import { createRewindStore } from './store.js'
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

      window.__RW_PROBE = {
        React,
        createRoot,
        RewindConfirmDialog,
        createRewindStore,
        zh,
        t,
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

test('real Chromium: RewindConfirmDialog renders cleanly in light, dark, and 390px narrow viewports', () => {
  const styles = `${HOST_DSW_TOKENS_CSS}\n${HUB_CSS}`
  const report = runStyleDomProbe({
    name: 'rewind-dialog-e2e',
    styles,
    viewportHeight: 920,
    waitForCompletion: true,
    html: `<div id="probe-shell"></div><script>${RUNTIME_BUNDLE}</script>`,
    measure: function measure() {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      const run = async () => {
        const { React, createRoot, RewindConfirmDialog, createRewindStore, zh, t, frameCss } = window.__RW_PROBE
        const shell = document.getElementById('probe-shell')
        const root = createRoot(shell)
        const submitted = []
        const opened = []
        const fetcher = async (url, init) => {
          if (String(url).includes('/preview')) {
            return {
              ok: true,
              json: async () => ({
                ok: true,
                mode: 'fork',
                isRunning: true,
                messagePreview: '把第二镜改成实验室滴管特写，再加两条产品对比字幕。',
                attachmentCount: 1,
                discardedMessageCount: 2,
                hasCheckpoint: true,
                changedArtifactCount: 2,
                artifacts: [
                  { kind: 'workflow-canvas', id: 'ws_1', title: '精华带货 v2', available: true, changed: true, fromVersion: 14, toVersion: 11, nodeDelta: 3 },
                  { kind: 'clip-project', id: 'clip_1', title: '口播精剪', available: true, changed: true, fromRevision: 6, toRevision: 4 },
                ],
              }),
            }
          }
          submitted.push(JSON.parse(init.body))
          return {
            ok: true,
            json: async () => ({
              ok: true,
              childSessionId: 's-child',
              returnedText: '把第二镜改成实验室滴管特写',
              failedArtifacts: [],
            }),
          }
        }

        const store = createRewindStore()
        store.open({ sessionId: 's1', messageId: 'm2' })
        root.render(React.createElement(RewindConfirmDialog, {
          request: store.getSnapshot().request,
          t,
          openSession: (id) => opened.push(id),
          store,
          fetchImpl: fetcher,
        }))
        await wait(40)
        const dialog = document.querySelector('[role="dialog"]')
        const lightBg = getComputedStyle(dialog).backgroundColor
        const lightText = dialog.innerText
        const sw = dialog.querySelector('[data-omx-rewind-switch]')
        const btn = dialog.querySelector('[data-omx-rewind-confirm]')
        const initialCta = btn.textContent
        sw.click()
        await wait(30)
        const toggledCta = btn.textContent
        sw.click()
        await wait(30)

        document.body.setAttribute('data-ds-dark-theme', '')
        await wait(20)
        const darkBg = getComputedStyle(dialog).backgroundColor

        document.body.removeAttribute('data-ds-dark-theme')
        const iframe = document.createElement('iframe')
        iframe.style.width = '390px'
        iframe.style.height = '844px'
        iframe.style.border = '0'
        document.body.appendChild(iframe)
        const idoc = iframe.contentDocument
        idoc.open()
        idoc.write('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + frameCss + '</style></head><body style="padding:12px"><div id="mroot"></div></body></html>')
        idoc.close()
        const mroot = createRoot(idoc.getElementById('mroot'))
        const mstore = createRewindStore()
        mstore.open({ sessionId: 's1', messageId: 'm2' })
        mroot.render(React.createElement(RewindConfirmDialog, {
          request: mstore.getSnapshot().request,
          t,
          store: mstore,
          fetchImpl: fetcher,
        }))
        await wait(40)

        const narrow = {
          scrollWidth: idoc.documentElement.scrollWidth,
          innerWidth: iframe.contentWindow.innerWidth,
          hasDialog: Boolean(idoc.querySelector('[data-omx-rewind-dialog]')),
          hasMiddleDot: idoc.body.innerText.includes('\u00b7'),
        }

        btn.click()
        await wait(40)

        return {
          done: true,
          light: {
            bg: lightBg,
            hasMiddleDot: lightText.includes('\u00b7'),
            overflowX: document.documentElement.scrollWidth > window.innerWidth,
            initialCta,
            toggledCta,
            confirmExpected: zh['rewind.confirmWithArtifacts'],
            chatOnlyExpected: zh['rewind.confirmChatOnly'],
          },
          dark: { bg: darkBg },
          narrow,
          submitted,
          opened,
        }
      }
      run().then(
        (res) => { document.title = 'RESULT:' + JSON.stringify(res) },
        (err) => { document.title = 'RESULT:' + JSON.stringify({ done: false, error: String(err && err.stack ? err.stack : err) }) },
      )
      return { pending: true }
    },
  })

  assert.equal(report.done, true, report.error || 'probe did not complete')
  assert.notEqual(report.light.bg, 'rgba(0, 0, 0, 0)')
  assert.notEqual(report.dark.bg, 'rgba(0, 0, 0, 0)')
  assert.notEqual(report.light.bg, report.dark.bg)
  assert.equal(report.light.hasMiddleDot, false)
  assert.equal(report.light.overflowX, false)
  assert.equal(report.light.initialCta, report.light.confirmExpected)
  assert.equal(report.light.toggledCta, report.light.chatOnlyExpected)
  assert.equal(report.narrow.hasDialog, true)
  assert.equal(report.narrow.hasMiddleDot, false)
  assert.ok(report.narrow.scrollWidth <= report.narrow.innerWidth)
  assert.equal(report.submitted.length, 1)
  assert.equal(report.submitted[0].restoreArtifacts, true)
  assert.deepEqual(report.opened, ['s-child'])
})
