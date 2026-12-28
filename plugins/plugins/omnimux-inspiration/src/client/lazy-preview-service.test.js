import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import { apply } from './index.js'

test('lazy preview service detaches before delegating so dispose cleans up and concurrent cold opens both run', async () => {
  const effects = []
  const opened = []
  let delegateDisposed = 0
  let loadCalls = 0
  let resolveChunk
  const dom = new JSDOM('<!doctype html><html lang="zh"><body></body></html>')
  const origLoader = globalThis.__dshLoadChunk
  const origWindow = globalThis.window
  const origDocument = globalThis.document
  const origMutationObserver = globalThis.MutationObserver
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.__dshLoadChunk = (spec) => {
    assert.equal(spec, './client.stage.js')
    loadCalls += 1
    return new Promise((resolve) => { resolveChunk = resolve })
  }
  try {
    const fakeCtx = {
      locale: { register: () => () => {}, bind: () => (k) => k, getSnapshot: () => ({ active: 'zh' }) },
      slots: { inject: () => () => {}, register: () => () => {} },
      effect: (fn) => {
        const stop = fn()
        if (typeof stop === 'function') effects.push(stop)
        return stop
      },
    }
    const fakeWindow = dom.window
    apply(fakeCtx)
    const lazyService = fakeWindow.__omnimuxInspirationPreview
    assert.ok(lazyService)
    lazyService.open({ row: { id: 'first' }, onClose() {} })
    lazyService.open({ row: { id: 'second' }, onClose() {} })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(loadCalls, 1)
    resolveChunk({
      registerPreviewService(_t, target) {
        target.__omnimuxInspirationPreview?.dispose?.('replaced')
        const real = {
          open(opts) {
            opened.push(opts.row.id)
            return () => {}
          },
          dispose() {
            delegateDisposed += 1
            if (target.__omnimuxInspirationPreview === real) delete target.__omnimuxInspirationPreview
          },
        }
        target.__omnimuxInspirationPreview = real
        return () => real.dispose()
      },
    })
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(opened, ['first', 'second'])
    lazyService.open({ row: { id: 'third' }, onClose() {} })
    assert.deepEqual(opened, ['first', 'second', 'third'])
    for (const stop of effects) stop()
    assert.equal(delegateDisposed, 1)
    assert.equal(fakeWindow.__omnimuxInspirationPreview, undefined)
  } finally {
    for (const stop of effects.splice(0)) stop()
    dom.window.close()
    if (origLoader === undefined) delete globalThis.__dshLoadChunk
    else globalThis.__dshLoadChunk = origLoader
    if (origWindow === undefined) delete globalThis.window
    else globalThis.window = origWindow
    if (origDocument === undefined) delete globalThis.document
    else globalThis.document = origDocument
    if (origMutationObserver === undefined) delete globalThis.MutationObserver
    else globalThis.MutationObserver = origMutationObserver
  }
})
