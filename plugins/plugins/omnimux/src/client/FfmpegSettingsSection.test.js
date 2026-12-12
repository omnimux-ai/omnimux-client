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

describe('FfmpegSettingsSection component', () => {
  it('renders ready, missing (Windows), custom invalid inline error, save, recheck, pick, and reset without middle dots or translationese', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' })
    const prevWin = globalThis.window
    const prevDoc = globalThis.document
    const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    let state = {
      ffmpegPath: '',
      revision: 1,
      platform: 'win32',
      detected: {
        missing: true,
        ffmpeg: '',
        ffprobe: '',
        version: null,
        source: 'none',
        configuredPath: '',
        installHint: '',
        error: '缺少 FFmpeg',
      },
    }
    const calls = { detect: [], save: [], pick: 0 }

    const apiStub = {
      readFfmpegSettings: async () => state,
      detectFfmpegPath: async (targetPath) => {
        calls.detect.push(targetPath)
        if (targetPath === 'C:\\broken\\ffmpeg.exe') {
          return {
            platform: 'win32',
            detected: {
              missing: true,
              ffmpeg: targetPath,
              ffprobe: 'C:\\broken\\ffprobe.exe',
              version: null,
              source: 'explicit',
              configuredPath: targetPath,
              error: '无法执行指定路径的 ffmpeg',
            },
          }
        }
        return {
          platform: 'win32',
          detected: {
            missing: false,
            ffmpeg: targetPath || 'C:\\Tools\\ffmpeg\\bin\\ffmpeg.exe',
            ffprobe: 'C:\\Tools\\ffmpeg\\bin\\ffprobe.exe',
            version: '8.1.2',
            source: targetPath ? 'explicit' : 'fallback',
            configuredPath: targetPath,
            error: '',
          },
        }
      },
      saveFfmpegSettings: async ({ ffmpegPath, expectedRevision }) => {
        calls.save.push({ ffmpegPath, expectedRevision })
        state = {
          ffmpegPath,
          revision: expectedRevision + 1,
          platform: 'win32',
          detected: ffmpegPath
            ? {
                missing: false,
                ffmpeg: ffmpegPath,
                ffprobe: 'C:\\Portable\\ffmpeg\\bin\\ffprobe.exe',
                version: '8.1.2',
                source: 'settings',
                configuredPath: ffmpegPath,
                error: '',
              }
            : {
                missing: true,
                ffmpeg: '',
                ffprobe: '',
                version: null,
                source: 'none',
                configuredPath: '',
                error: '',
              },
        }
        return state
      },
      pickFfmpegFile: async () => {
        calls.pick += 1
        return { ok: true, status: 200, body: { path: 'C:\\Portable\\ffmpeg\\bin\\ffmpeg.exe' } }
      },
    }

    const FfmpegSettingsSection = await loadFfmpegSection(apiStub)
    const { createRoot } = await import('react-dom/client')
    const container = dom.window.document.getElementById('root')
    let root = createRoot(container)
    const t = (k) => zh[k] || k

    try {
      await act(async () => {
        root.render(React.createElement(FfmpegSettingsSection, { t }))
      })
      await flushUi()

      // Missing state on win32 displays winget install command and zero middle dots / translationese
      const initialText = container.textContent
      assert.match(initialText, /未找到 FFmpeg/)
      assert.match(initialText, /winget install Gyan\.FFmpeg/)
      assert.equal(initialText.includes('·'), false)
      assert.equal(initialText.includes('检测到'), false)

      // Enter invalid path + click Recheck -> shows inline role="alert"
      const input = container.querySelector('input')
      await act(async () => {
        setControlledInputValue(dom.window, input, 'C:\\broken\\ffmpeg.exe')
      })
      assert.equal(container.querySelector('input').value, 'C:\\broken\\ffmpeg.exe')
      const btn = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)
      await act(async () => {
        btn(zh['ffmpeg.recheck']).click()
      })
      await flushUi()
      assert.deepEqual(calls.detect, ['C:\\broken\\ffmpeg.exe'])
      assert.equal(container.querySelector('[role="alert"]')?.textContent, '无法执行指定路径的 ffmpeg')

      // Pick valid executable -> updates draft + probes
      await act(async () => {
        btn(zh['ffmpeg.pick']).click()
      })
      await flushUi()
      assert.equal(calls.pick, 1)
      assert.equal(container.querySelector('input').value, 'C:\\Portable\\ffmpeg\\bin\\ffmpeg.exe')
      assert.match(container.textContent, /8\.1\.2/)

      // Save -> persists path and advances revision
      await act(async () => {
        btn(zh['ffmpeg.save']).click()
      })
      await flushUi()
      assert.deepEqual(calls.save[0], { ffmpegPath: 'C:\\Portable\\ffmpeg\\bin\\ffmpeg.exe', expectedRevision: 1 })
      assert.match(container.textContent, /已就绪（自定义路径）/)
      assert.equal(container.textContent.includes('·'), false)

      // Reset -> clears path cleanly back to auto mode
      await act(async () => {
        btn(zh['ffmpeg.resetAuto']).click()
      })
      await flushUi()
      assert.deepEqual(calls.save[1], { ffmpegPath: '', expectedRevision: 2 })
      assert.equal(container.querySelector('input').value, '')

      // Spot-check English locale also contains zero middle dots
      for (const [k, v] of Object.entries(en)) {
        if (k.startsWith('ffmpeg.')) assert.equal(v.includes('·'), false, `en.${k} must not contain middle dot`)
      }
    } finally {
      await act(async () => { root.unmount() })
      globalThis.window = prevWin
      globalThis.document = prevDoc
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })

  it('hides install command box on initial read failure and preserves draft when reset fails', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' })
    const prevWin = globalThis.window
    const prevDoc = globalThis.document
    const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    let failRead = true
    const FfmpegSettingsSection = await loadFfmpegSection({
      readFfmpegSettings: async () => {
        if (failRead) throw new Error('service unavailable')
        return {
          ffmpegPath: 'C:\\Saved\\ffmpeg.exe',
          revision: 5,
          platform: 'win32',
          detected: { missing: false, ffmpeg: 'C:\\Saved\\ffmpeg.exe', ffprobe: 'C:\\Saved\\ffprobe.exe', version: '8.1.2', source: 'settings', configuredPath: 'C:\\Saved\\ffmpeg.exe', error: '' },
        }
      },
      detectFfmpegPath: async () => ({ platform: 'win32', detected: { missing: true, error: '' } }),
      saveFfmpegSettings: async () => { throw new Error('设置已被更新，请刷新后重试') },
      pickFfmpegFile: async () => ({ ok: true, status: 200, body: { path: '' } }),
    })

    const { createRoot } = await import('react-dom/client')
    const container = dom.window.document.getElementById('root')
    let root = createRoot(container)
    const t = (k) => zh[k] || k

    try {
      await act(async () => { root.render(React.createElement(FfmpegSettingsSection, { t })) })
      await flushUi()
      assert.equal(container.querySelector(`[aria-label="${zh['ffmpeg.installCommand']}"]`), null)

      failRead = false
      await act(async () => { root.unmount() })
      root = createRoot(container)
      await act(async () => { root.render(React.createElement(FfmpegSettingsSection, { t })) })
      await flushUi()
      assert.equal(container.querySelector('input').value, 'C:\\Saved\\ffmpeg.exe')

      const resetBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === zh['ffmpeg.resetAuto'])
      await act(async () => { resetBtn.click() })
      await flushUi()
      assert.equal(container.querySelector('input').value, 'C:\\Saved\\ffmpeg.exe')
      assert.match(container.querySelector('[role="alert"]')?.textContent || '', /设置已被更新/)
    } finally {
      await act(async () => { root.unmount() })
      globalThis.window = prevWin
      globalThis.document = prevDoc
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct
      dom.window.close()
    }
  })
})
