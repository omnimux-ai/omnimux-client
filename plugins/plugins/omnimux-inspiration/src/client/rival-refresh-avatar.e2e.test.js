import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import '../../tests/fixtures/dom-bootstrap.mjs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { DOM_RENDER_LOADERS } from '../../tests/fixtures/dom-render-build.mjs'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const filterSource = join(here, 'RivalAccountFilter.jsx')
const shimEntry = join(here, '../../tests/fixtures', 'ui-kit-shim.mjs')
const cacheDir = join(here, '.esbuild-cache', 'rival-avatar-e2e')
let bundleSeq = 0

after(() => {
  rmSync(cacheDir, { recursive: true, force: true })
})

async function loadFilterModule() {
  mkdirSync(cacheDir, { recursive: true })
  bundleSeq += 1
  const outFile = join(cacheDir, `rival-filter-${bundleSeq}.mjs`)
  const result = await esbuild.build({
    loader: DOM_RENDER_LOADERS,
    absWorkingDir: join(here, '..', '..'),
    entryPoints: [filterSource],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    plugins: [dshPrimitivesForTest(), {
      name: 'ui-kit-shim',
      setup(build) {
        build.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: shimEntry }))
      },
    }],
  })
  const code = result.outputFiles?.[0]?.text
  assert.ok(code && code.length > 0, 'esbuild produced no bundle for RivalAccountFilter.jsx')
  writeFileSync(outFile, code)
  return import(`${outFile}?seq=${bundleSeq}`)
}

describe('E2E：AccountFilterRow 头像加载失败回退首字母 (#1505)', () => {
  it('失效头像触发 error 后回退首字母，更新 URL 后重新渲染 img', async () => {
    const filterMod = await loadFilterModule()
    const dom = new JSDOM('<!DOCTYPE html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
    const prevWindow = globalThis.window
    const prevDoc = globalThis.document
    const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const container = dom.window.document.getElementById('host')
    const reactRoot = createRoot(container)
    const t = (key) => zh[key] || key
    const baseRow = {
      id: 'ra_demo_avatar',
      nickname: 'Demo Avatar',
      handle: '@demo_avatar',
      platform: 'x',
      profileUrl: 'https://x.com/demo_avatar',
      initial: 'D',
      refresh_state: 'idle',
      error_code: null,
      avatarUrl: '/omnimux/inspiration/local/media/missing/broken.jpg',
    }
    try {
      await act(async () => {
        reactRoot.render(React.createElement(filterMod.AccountFilterRow, {
          row: baseRow,
          t,
          onSelect() {},
          onOpenProfile() {},
        }))
      })
      const firstImg = container.querySelector('.omnimux-rival-filter-avatar img')
      assert.equal(firstImg?.getAttribute('src'), baseRow.avatarUrl)

      await act(async () => {
        firstImg.dispatchEvent(new dom.window.Event('error'))
      })
      assert.equal(container.querySelector('.omnimux-rival-filter-avatar img')?.getAttribute('src') ?? null, null)
      assert.equal(container.querySelector('.omnimux-rival-filter-avatar')?.textContent?.trim(), 'D')

      const updatedUrl = '/omnimux/inspiration/local/media/rival-accounts/avatars/recovered.webp'
      await act(async () => {
        reactRoot.render(React.createElement(filterMod.AccountFilterRow, {
          row: { ...baseRow, avatarUrl: updatedUrl },
          t,
          onSelect() {},
          onOpenProfile() {},
        }))
      })
      const recoveredImg = container.querySelector('.omnimux-rival-filter-avatar img')
      assert.equal(recoveredImg?.getAttribute('src'), updatedUrl)
    } finally {
      await act(async () => reactRoot.unmount())
      globalThis.window = prevWindow
      globalThis.document = prevDoc
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })
})
