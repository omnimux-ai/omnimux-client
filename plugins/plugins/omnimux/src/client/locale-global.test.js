import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const chromeSource = readFileSync(join(here, 'chrome.js'), 'utf8')

describe('installLocaleGlobal (Hub __omnimuxLocale single producer)', () => {
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
  }
  let chromeModule

  before(async () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    chromeModule = await import('./chrome.js')
  })

  after(() => {
    if (saved.window === undefined) delete globalThis.window
    else globalThis.window = saved.window
    if (saved.document === undefined) delete globalThis.document
    else globalThis.document = saved.document
  })

  it('sets target.__omnimuxLocale and removes it only when identity matches on dispose', () => {
    const { LOCALE_GLOBAL_KEY, installLocaleGlobal } = chromeModule
    const fakeWindow = {}
    const localeA = { active: 'en', getLocale: () => ({ active: 'en' }) }
    const localeB = { active: 'zh-CN', getLocale: () => ({ active: 'zh-CN' }) }

    const disposeA = installLocaleGlobal(localeA, fakeWindow)
    assert.equal(fakeWindow[LOCALE_GLOBAL_KEY], localeA)

    // Superseding instance replaces the handle; old disposer must not wipe the newer handle.
    const disposeB = installLocaleGlobal(localeB, fakeWindow)
    assert.equal(fakeWindow[LOCALE_GLOBAL_KEY], localeB)
    disposeA()
    assert.equal(fakeWindow[LOCALE_GLOBAL_KEY], localeB)

    // Matching disposer cleans up cleanly.
    disposeB()
    assert.equal(Object.hasOwn(fakeWindow, LOCALE_GLOBAL_KEY), false)
  })

  it('no-ops gracefully when target or locale is missing', () => {
    const { LOCALE_GLOBAL_KEY, installLocaleGlobal } = chromeModule
    const fakeWindow = {}
    const disposeMissingLocale = installLocaleGlobal(null, fakeWindow)
    disposeMissingLocale()
    assert.equal(Object.hasOwn(fakeWindow, LOCALE_GLOBAL_KEY), false)

    const disposeMissingTarget = installLocaleGlobal({ active: 'zh-CN' }, null)
    disposeMissingTarget()
  })

  it('wires installLocaleGlobal(ctx.locale) inside installHubChrome via ctx.effect', () => {
    assert.match(chromeSource, /ctx\.effect\(\(\)\s*=>\s*installLocaleGlobal\(ctx\.locale\)/)
  })
})
