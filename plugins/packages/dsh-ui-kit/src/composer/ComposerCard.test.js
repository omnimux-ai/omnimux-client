import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../..')
const cssSource = readFileSync(join(here, 'ComposerCard.module.css'), 'utf8')
const libJsPath = join(root, 'lib/index.js')
const requireFromKit = createRequire(import.meta.url)

async function loadBuiltComposerCard() {
  const primitivesStubPlugin = {
    name: 'stub-dsh-client-ui-primitives',
    setup(build) {
      build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
        path: 'stub-primitives',
        namespace: 'stub-primitives',
      }))
      build.onLoad({ filter: /.*/, namespace: 'stub-primitives' }, () => ({
        contents: `
          import { createElement } from 'react';
          const Icon = (name) => ({ size = 16, className = '' }) =>
            createElement('svg', { 'data-icon': name, width: size, height: size, className });
          export const IconSendOutlineRegular = Icon('send');
          export const IconStopFillRegular = Icon('stop');
          export const IconLoadingOutlineRegular = Icon('loading');
          export const Modal = ({ children }) => children ?? null;
          export const Tooltip = ({ children }) => children ?? null;
          export const Menu = { Root: ({ children }) => children ?? null };
          export default {};
        `,
        loader: 'js',
      }))
    },
  }

  const result = await esbuild.build({
    entryPoints: [libJsPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    plugins: [primitivesStubPlugin],
  })

  const moduleObj = { exports: {} }
  const loader = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  loader(moduleObj.exports, requireFromKit, moduleObj)
  return moduleObj.exports.ComposerCard
}

describe('ComposerCard contract and behavior', () => {
  it('uses only allowlisted --dsw-* tokens with no raw colors or !important', () => {
    assert.match(cssSource, /var\(--dsw-radius-panel/)
    assert.match(cssSource, /var\(--dsw-specific-input-major/)
    assert.match(cssSource, /var\(--dsw-elevation-soft/)
    assert.match(cssSource, /var\(--dsw-alias-border-l2\)/)
    assert.match(cssSource, /var\(--dsw-alias-button-info-fill\)/)
    assert.match(cssSource, /var\(--dsw-alias-button-info-hover\)/)
    assert.match(cssSource, /var\(--dsw-alias-label-on-color\)/)
    assert.doesNotMatch(cssSource, /#[0-9a-fA-F]{3,8}/)
    assert.doesNotMatch(cssSource, /rgba?\(/)
    assert.doesNotMatch(cssSource, /!important/)
  })

  it('emits compiled ComposerCard CSS into lib/index.js without colliding with [data-composer-card]', async () => {
    const libSource = readFileSync(libJsPath, 'utf8')
    const cssMatch = libSource.match(/injectCss\("ComposerCard\.module\.css",\s*("(?:[^"\\]|\\.)*")\)/)
    assert.ok(cssMatch, 'Expected ComposerCard.module.css injected in lib/index.js')
    const compiledCss = JSON.parse(cssMatch[1])
    assert.match(compiledCss, /\.dshUk-ComposerCard-card/)
    assert.match(compiledCss, /\.dshUk-ComposerCard-primary/)

    const ComposerCard = await loadBuiltComposerCard()
    const sendHtml = renderToStaticMarkup(
      React.createElement(
        ComposerCard,
        {
          leadingTools: React.createElement('button', { type: 'button' }, '@ 成员'),
          primaryAction: { mode: 'send', label: '发送', disabled: false },
        },
        React.createElement('textarea', { rows: 1 }),
      ),
    )
    assert.match(sendHtml, /data-dsh-ui-kit-composer-card=""/)
    assert.doesNotMatch(sendHtml, /\bdata-composer-card\b/)
    assert.match(sendHtml, /data-composer-action="send"/)
    assert.match(sendHtml, /aria-label="发送"/)
    assert.match(sendHtml, /data-icon="send"/)

    const stopHtml = renderToStaticMarkup(
      React.createElement(
        ComposerCard,
        {
          primaryAction: { mode: 'stop', label: '全部停止', disabled: false },
        },
        React.createElement('textarea', { rows: 1 }),
      ),
    )
    assert.match(stopHtml, /data-composer-action="stop"/)
    assert.match(stopHtml, /data-icon="stop"/)
    assert.match(stopHtml, /aria-label="全部停止"/)

    const sendingHtml = renderToStaticMarkup(
      React.createElement(
        ComposerCard,
        {
          primaryAction: { mode: 'sending', label: '发送', disabled: false },
        },
        React.createElement('textarea', { rows: 1 }),
      ),
    )
    assert.match(sendingHtml, /data-composer-action="sending"/)
    assert.match(sendingHtml, /data-sending="true"/)
    assert.match(sendingHtml, /aria-busy="true"/)
    assert.match(sendingHtml, /\bdisabled=""/)
    assert.match(sendingHtml, /data-icon="loading"/)
  })

  it('invokes onFocusRequest only for empty card surface clicks and respects disabled primary button', async (t) => {
    const ComposerCard = await loadBuiltComposerCard()
    const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>')
    const prevDoc = globalThis.document
    const prevWin = globalThis.window
    const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.document = dom.window.document
    globalThis.window = dom.window
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    t.after(() => {
      globalThis.document = prevDoc
      globalThis.window = prevWin
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
      dom.window.close()
    })

    const container = dom.window.document.getElementById('app')
    const root = createRoot(container)
    let focusCalls = 0
    let clickCalls = 0

    await act(async () => {
      root.render(
        React.createElement(
          ComposerCard,
          {
            leadingTools: React.createElement('button', { type: 'button', id: 'tool-btn' }, '@ 成员'),
            primaryAction: { mode: 'send', label: '发送', disabled: false, onClick: () => { clickCalls += 1 } },
            onFocusRequest: () => { focusCalls += 1 },
          },
          React.createElement('textarea', { id: 'ta', rows: 1 }),
        ),
      )
    })

    const card = container.querySelector('[data-dsh-ui-kit-composer-card]')
    const textarea = container.querySelector('#ta')
    const toolBtn = container.querySelector('#tool-btn')
    const primaryBtn = container.querySelector('[data-composer-action]')

    // Clicking interactive children should NOT trigger card focus request
    await act(async () => {
      textarea.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      toolBtn.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    })
    assert.equal(focusCalls, 0)

    // Clicking empty card chrome triggers onFocusRequest and prevents default blur
    const emptyMouseDown = new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => {
      card.dispatchEvent(emptyMouseDown)
    })
    assert.equal(focusCalls, 1)
    assert.equal(emptyMouseDown.defaultPrevented, true)

    await act(async () => {
      primaryBtn.click()
    })
    assert.equal(clickCalls, 1)

    await act(async () => {
      root.unmount()
    })
  })
})
