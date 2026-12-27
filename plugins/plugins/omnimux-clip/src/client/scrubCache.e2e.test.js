import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const vendorDir = join(clientDir, 'openreel')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const previewSourcePath = join(vendorDir, 'web', 'components', 'editor', 'Preview.tsx')
const e2eTmp = mkdtempSync(join(tmpdir(), 'clip-scrub-e2e-'))
const e2eOutfile = join(e2eTmp, 'scrub-e2e.mjs')

await build({
  stdin: {
    contents: `
      export { PersistentScrubCache, scrubMediaIdentity } from './openreel/web/components/editor/preview/persistent-scrub-cache.ts';
      export { IndexedDbChunkStore } from './openreel/core/render-cache/chunk-store.ts';
      export { sharedPlaybackGate } from './openreel/core/playback/playback-gate.ts';
    `,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  outfile: e2eOutfile,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  alias: {
    '@openreel/core': join(vendorDir, 'core'),
    '@openreel/ui': join(vendorDir, 'ui'),
    '@openreel/agent': join(vendorDir, 'agent'),
    '@openreel/creation-schema': join(vendorDir, 'creation-schema'),
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: { 'import.meta.env': '{}' },
})

const { PersistentScrubCache, scrubMediaIdentity, IndexedDbChunkStore, sharedPlaybackGate } = await import(
  pathToFileURL(e2eOutfile).href,
)

after(() => {
  rmSync(e2eTmp, { recursive: true, force: true })
})

function installBrowserScrubFakes() {
  const databases = new Map()
  let closeCalls = 0
  let drawnPixels = 0

  const makeRequest = (executor) => {
    const req = { result: undefined, error: null, onupgradeneeded: null, onsuccess: null, onerror: null }
    queueMicrotask(() => {
      try {
        executor(req)
      } catch (err) {
        req.error = err
        req.onerror?.({ target: req })
      }
    })
    return req
  }

  const indexedDB = {
    open(name, version = 1) {
      return makeRequest((req) => {
        let entry = databases.get(name)
        const needsUpgrade = !entry || entry.version < version
        if (!entry) {
          entry = { version, stores: new Map() }
          databases.set(name, entry)
        }
        entry.version = version
        const db = {
          objectStoreNames: {
            contains: (storeName) => entry.stores.has(storeName),
          },
          createObjectStore(storeName) {
            if (!entry.stores.has(storeName)) entry.stores.set(storeName, new Map())
            return {}
          },
          transaction(storeName) {
            const map = entry.stores.get(storeName) ?? new Map()
            entry.stores.set(storeName, map)
            const tx = { oncomplete: null, onerror: null, onabort: null }
            const scheduleComplete = () => queueMicrotask(() => tx.oncomplete?.({ target: tx }))
            tx.objectStore = () => ({
              get: (key) => makeRequest((gReq) => {
                gReq.result = map.get(key)
                gReq.onsuccess?.({ target: gReq })
              }),
              put: (val, key) => {
                map.set(key, val)
                scheduleComplete()
                return {}
              },
              delete: (key) => {
                map.delete(key)
                scheduleComplete()
                return {}
              },
              clear: () => {
                map.clear()
                scheduleComplete()
                return {}
              },
            })
            return tx
          },
          close() {
            closeCalls += 1
          },
        }
        req.result = db
        if (needsUpgrade) req.onupgradeneeded?.({ target: req })
        req.onsuccess?.({ target: req })
      })
    },
  }

  class FakeOffscreenCanvas {
    constructor(width, height) {
      this.width = width
      this.height = height
      this.tag = ''
    }
    getContext() {
      return {
        drawImage: (img) => {
          drawnPixels += (img.width ?? 1) * (img.height ?? 1)
          this.tag = img.tag ?? 'frame'
        },
      }
    }
    async convertToBlob() {
      const text = JSON.stringify({ tag: this.tag, width: this.width, height: this.height })
      return new Blob([text], { type: 'image/jpeg' })
    }
  }

  const createImageBitmap = async (blobOrBitmap) => {
    if (typeof blobOrBitmap?.text === 'function') {
      const parsed = JSON.parse(await blobOrBitmap.text())
      return { tag: parsed.tag, width: parsed.width, height: parsed.height, closed: false, close() { this.closed = true } }
    }
    return { tag: blobOrBitmap.tag ?? 'copy', width: blobOrBitmap.width, height: blobOrBitmap.height, closed: false, close() { this.closed = true } }
  }

  return {
    indexedDB,
    FakeOffscreenCanvas,
    createImageBitmap,
    getStats: () => ({ closeCalls, drawnPixels }),
  }
}

test('E2E: Preview.tsx + built lib/client.js wire PersistentScrubCache with IndexedDbChunkStore and OffscreenCanvas roundtrip', async (t) => {
  const fakes = installBrowserScrubFakes()
  const prevIdb = globalThis.indexedDB
  const prevCanvas = globalThis.OffscreenCanvas
  const prevCreateBitmap = globalThis.createImageBitmap
  globalThis.indexedDB = fakes.indexedDB
  globalThis.OffscreenCanvas = fakes.FakeOffscreenCanvas
  globalThis.createImageBitmap = fakes.createImageBitmap
  t.after(() => {
    globalThis.indexedDB = prevIdb
    globalThis.OffscreenCanvas = prevCanvas
    globalThis.createImageBitmap = prevCreateBitmap
  })

  // 1. Verify Preview.tsx and the compiled client bundle wire the persistent scrub cache & warming path.
  const previewSrc = readFileSync(previewSourcePath, 'utf8')
  assert.ok(previewSrc.includes('openreel-scrub-cache'))
  assert.ok(previewSrc.includes('warmMediaSequentially'))
  assert.ok(previewSrc.includes('persistentScrubCacheRef.current?.dispose()'))

  if (existsSync(bundlePath)) {
    const builtBundle = readFileSync(bundlePath, 'utf8')
    assert.ok(builtBundle.includes('openreel-scrub-cache'))
    assert.ok(builtBundle.includes('warmMediaSequentially'))
  }

  // 2. End-to-end persistence using default OffscreenCanvas JPEG encoder + IndexedDbChunkStore across reloads.
  const mediaItem = { id: 'vid_e2e', omnimuxSource: { digest: 'b'.repeat(64) } }
  const identity = scrubMediaIdentity(mediaItem)

  const writer = new PersistentScrubCache({
    store: new IndexedDbChunkStore('openreel-scrub-cache'),
    gate: sharedPlaybackGate,
    intervalSec: 0.5,
  })
  sharedPlaybackGate.setReason('playback', false)

  const warmRes = await writer.warmMediaSequentially({
    mediaIdentity: identity,
    durationSec: 1.2,
    decodeAt: async (timeSec) => ({
      tag: `idb-${timeSec}`,
      width: 640,
      height: 360,
      closed: false,
      close() { this.closed = true },
    }),
  })
  assert.equal(warmRes.aborted, false)
  assert.ok(warmRes.decodedCount >= 2)
  writer.dispose()
  await Promise.resolve()
  assert.equal(fakes.getStats().closeCalls, 1)
  assert.ok(fakes.getStats().drawnPixels > 0)

  // New instance simulates reopened editor reading from the same IndexedDbChunkStore.
  const reader = new PersistentScrubCache({
    store: new IndexedDbChunkStore('openreel-scrub-cache'),
    gate: sharedPlaybackGate,
    intervalSec: 0.5,
  })
  const hit = await reader.getNearest(identity, 0.52)
  assert.ok(hit)
  assert.equal(hit.tier, 'persistent')
  assert.equal(hit.bucketTimeSec, 0.5)
  assert.equal(hit.frame.width, 320)
  reader.dispose()
  await Promise.resolve()
  assert.equal(fakes.getStats().closeCalls, 2)
})
