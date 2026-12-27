import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const require = createRequire(import.meta.url)

async function loadFfmpegSection(apiStub) {
  const output = await build({
    entryPoints: [join(here, 'FfmpegSettingsSection.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [resolve(repo, 'plugins/omnimux/node_modules')],
    external: ['react', 'react-dom', 'dsh-ui-kit', './ffmpeg-settings-api.js'],
    loader: { '.jsx': 'jsx', '.js': 'jsx' },
  })

  const dshStub = {
    Button: ({ children, onClick, disabled, loading, variant, ...rest }) => React.createElement('button', {
      type: 'button',
      disabled: Boolean(disabled),
      'data-variant': variant,
      'data-loading': loading ? 'true' : undefined,
      onClick,
      ...rest,
    }, children),
    InputField: ({ value, onChange, disabled, ...rest }) => React.createElement('input', {
      type: 'text',
      value: value ?? '',
      disabled: Boolean(disabled),
      onChange,
      ...rest,
    }),
  }

  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id === 'dsh-ui-kit') return dshStub
    if (id === './ffmpeg-settings-api.js') return apiStub
    return require(id)
  }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports.FfmpegSettingsSection
}

function setControlledInputValue(win, input, value) {
  const tracker = input._valueTracker
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  if (tracker) tracker.setValue('__prev__')
  input.dispatchEvent(new win.Event('input', { bubbles: true }))
  input.dispatchEvent(new win.Event('change', { bubbles: true }))
}

async function flushUi(ms = 20) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms))
  })
}

describe('FfmpegSettingsSection async isolation', () => {
  it('isolates Save spinner from Recheck, falls back Recheck to readFfmpegSettings when revision is null, and skips detect after unmount during pick', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' })
    const prevWin = globalThis.window
    const prevDoc = globalThis.document
    const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    let releaseSave = null
    let releasePick = null
    let readCount = 0
    let detectCount = 0
    let failInitialRead = false

    const FfmpegSettingsSection = await loadFfmpegSection({
      readFfmpegSettings: async () => {
        readCount += 1
        if (failInitialRead) {
          failInitialRead = false
          throw new Error('initial read failed')
        }
        return {
          ffmpegPath: '',
          revision: 3,
          platform: 'darwin',
          detected: { missing: true, ffmpeg: '', ffprobe: '', version: null, source: 'none', configuredPath: '', error: '' },
        }
      },
      detectFfmpegPath: async () => {
        detectCount += 1
        return {
          platform: 'darwin',
          detected: { missing: false, ffmpeg: '/opt/homebrew/bin/ffmpeg', ffprobe: '/opt/homebrew/bin/ffprobe', version: '7.1', source: 'explicit', configuredPath: '/opt/homebrew/bin/ffmpeg', error: '' },
        }
      },
      saveFfmpegSettings: async ({ ffmpegPath, expectedRevision }) => {
        return new Promise((resolve) => {
          releaseSave = () => resolve({
            ffmpegPath,
            revision: expectedRevision + 1,
            platform: 'darwin',
            detected: { missing: false, ffmpeg: ffmpegPath, ffprobe: '/opt/homebrew/bin/ffprobe', version: '7.1', source: 'settings', configuredPath: ffmpegPath, error: '' },
          })
        })
      },
      pickFfmpegFile: async () => new Promise((resolve) => {
        releasePick = () => resolve({ ok: true, status: 200, body: { path: '/opt/homebrew/bin/ffmpeg' } })
      }),
    })

    const { createRoot } = await import('react-dom/client')
    const container = dom.window.document.getElementById('root')
    let root = createRoot(container)
    const zhMap = new Map(Object.entries(zh))
    const t = (k) => zhMap.get(k) || k
    const findBtn = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)

    try {
      // 1. Save spinner isolation
      await act(async () => { root.render(React.createElement(FfmpegSettingsSection, { t })) })
      await flushUi()
      await act(async () => {
        setControlledInputValue(dom.window, container.querySelector('input'), '/opt/homebrew/bin/ffmpeg')
      })
      await act(async () => {
        findBtn(zh['ffmpeg.save']).click()
      })
      assert.equal(findBtn(zh['ffmpeg.save'])?.getAttribute('data-loading'), 'true')
      const recheckBtn = findBtn(zh['ffmpeg.recheck'])
      assert.ok(recheckBtn, 'Recheck label must not switch to detectingShort while saving')
      assert.equal(recheckBtn.getAttribute('data-loading'), null)
      assert.equal(container.textContent.includes(zh['ffmpeg.detectingShort']), false)
      assert.equal(findBtn(zh['ffmpeg.pick'])?.getAttribute('data-loading'), null)
      assert.equal(findBtn(zh['ffmpeg.resetAuto'])?.getAttribute('data-loading'), null)
      await act(async () => { releaseSave() })
      await flushUi()

      // 2. Unmount during pick() must not trigger detectFfmpegPath
      await act(async () => { findBtn(zh['ffmpeg.pick']).click() })
      assert.equal(findBtn(zh['ffmpeg.pick'])?.getAttribute('data-loading'), 'true')
      await act(async () => { root.unmount() })
      await act(async () => {
        releasePick()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(detectCount, 0)

      // 3. Recheck falls back to readFfmpegSettings() when revision === null
      failInitialRead = true
      readCount = 0
      root = createRoot(container)
      await act(async () => { root.render(React.createElement(FfmpegSettingsSection, { t })) })
      await flushUi()
      assert.equal(readCount, 1)
      await act(async () => { findBtn(zh['ffmpeg.recheck']).click() })
      await flushUi()
      assert.equal(readCount, 2)
      assert.equal(detectCount, 0)
    } finally {
      try {
        await act(async () => { root.unmount() })
      } catch {
        // already unmounted
      }
      globalThis.window = prevWin
      globalThis.document = prevDoc
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })
})
