import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const directory = fileURLToPath(new URL('./', import.meta.url))
const vendor = fileURLToPath(new URL('./openreel/', import.meta.url))
const require = createRequire(import.meta.url)

const built = await build({
  stdin: {
    contents: `
      export {
        PersistentScrubCache,
        scrubMediaIdentity,
        scrubBucketKey,
      } from './openreel/web/components/editor/preview/persistent-scrub-cache.ts';
      export { MemoryChunkStore } from './openreel/core/render-cache/chunk-store.ts';
      export { PlaybackGate } from './openreel/core/playback/playback-gate.ts';
    `,
    resolveDir: directory,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  alias: {
    '@openreel/core': `${vendor}core`,
    '@openreel/ui': `${vendor}ui`,
    '@openreel/agent': `${vendor}agent`,
    '@openreel/creation-schema': `${vendor}creation-schema`,
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: { 'import.meta.env': '{}' },
})

const mod = { exports: {} }
new Function('require', 'module', 'exports', built.outputFiles[0].text)(require, mod, mod.exports)
const {
  PersistentScrubCache,
  scrubMediaIdentity,
  scrubBucketKey,
  MemoryChunkStore,
  PlaybackGate,
} = mod.exports

function makeFakeFrame(tag, width = 320, height = 180) {
  return {
    tag,
    width,
    height,
    closed: false,
    close() {
      this.closed = true
    },
  }
}

async function encodeFakeFrame(frame) {
  const bytes = new TextEncoder().encode(JSON.stringify({ tag: frame.tag, w: frame.width, h: frame.height }))
  return bytes.buffer
}

async function decodeFakeFrame(buffer) {
  const parsed = JSON.parse(new TextDecoder().decode(buffer))
  return makeFakeFrame(parsed.tag, parsed.w, parsed.h)
}

describe('PersistentScrubCache (P4 Pillar 1)', () => {
  it('derives deterministic media identity from SHA-256 digest or file metadata fallback', () => {
    const sha = 'a'.repeat(64)
    assert.equal(
      scrubMediaIdentity({ id: 'm1', sourceRef: { digest: sha }, sourceFile: { size: 100, lastModified: 200 } }),
      `sha256:${sha}`,
    )
    assert.equal(
      scrubMediaIdentity({ id: 'm2', omnimuxSource: { digest: sha } }),
      `sha256:${sha}`,
    )
    assert.equal(
      scrubMediaIdentity({ id: 'm3', sourceFile: { size: 4200, lastModified: 999 } }),
      'media:m3:4200:999',
    )
    assert.equal(scrubBucketKey('sha256:abc', 7), 'sha256:abc:b:7')
  })

  it('persists frames across cache instances via L2 ChunkStore and promotes hits into L1 memory', async () => {
    const sharedStore = new MemoryChunkStore()
    let clock = 1000
    const writer = new PersistentScrubCache({
      store: sharedStore,
      intervalSec: 0.5,
      toleranceSec: 0.75,
      now: () => clock,
      encodeFrame: encodeFakeFrame,
      decodeFrame: decodeFakeFrame,
    })

    const f1 = makeFakeFrame('frame-at-1s')
    const saved = await writer.putBucket('media:clip1:10:20', 1.02, f1)
    assert.equal(saved, true)
    assert.equal(writer.stats().memoryEntries, 1)
    assert.equal(writer.stats().persistentEntries, 1)

    // Simulated page reload: new PersistentScrubCache with empty L1 pointing at same L2 store.
    const reader = new PersistentScrubCache({
      store: sharedStore,
      intervalSec: 0.5,
      toleranceSec: 0.75,
      now: () => clock + 500,
      encodeFrame: encodeFakeFrame,
      decodeFrame: decodeFakeFrame,
    })
    assert.equal(reader.stats().memoryEntries, 0)

    const firstLookup = await reader.getNearest('media:clip1:10:20', 1.15)
    assert.ok(firstLookup)
    assert.equal(firstLookup.tier, 'persistent')
    assert.equal(firstLookup.bucketTimeSec, 1.0)
    assert.equal(firstLookup.frame.tag, 'frame-at-1s')

    // Second lookup on reader hits promoted L1 memory tier directly.
    const secondLookup = await reader.getNearest('media:clip1:10:20', 1.05)
    assert.ok(secondLookup)
    assert.equal(secondLookup.tier, 'memory')
    assert.equal(secondLookup.frame.tag, 'frame-at-1s')
  })

  it('warms buckets strictly sequentially in ascending time order and yields to PlaybackGate', async () => {
    const store = new MemoryChunkStore()
    const gate = new PlaybackGate({ cooldownMs: 0 })
    const cache = new PersistentScrubCache({
      store,
      gate,
      intervalSec: 0.5,
      maxFramesPerMedia: 10,
      encodeFrame: encodeFakeFrame,
      decodeFrame: decodeFakeFrame,
    })

    // Pre-populate bucket 0 so warming skips already cached timestamps.
    await cache.persistBucket('sha256:seq', 0, makeFakeFrame('pre-0'))

    const decodedTimes = []
    gate.setReason('playback', true)

    let warmResolved = false
    const warmPromise = cache.warmMediaSequentially({
      mediaIdentity: 'sha256:seq',
      durationSec: 2.1,
      decodeAt: async (timeSec) => {
        decodedTimes.push(timeSec)
        return makeFakeFrame(`t-${timeSec}`)
      },
    }).then((res) => {
      warmResolved = true
      return res
    })

    // While PlaybackGate is held by playback, zero frames should decode.
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(warmResolved, false)
    assert.deepEqual(decodedTimes, [])

    // Release PlaybackGate -> sequential decoding finishes in strictly ascending order.
    gate.setReason('playback', false)
    const summary = await warmPromise
    assert.equal(summary.aborted, false)
    assert.equal(summary.skippedCount, 1)
    assert.ok(summary.decodedCount >= 3)
    for (let i = 1; i < decodedTimes.length; i += 1) {
      assert.ok(
        decodedTimes[i] > decodedTimes[i - 1],
        `Expected strictly ascending decode timestamps, got ${decodedTimes[i - 1]} then ${decodedTimes[i]}`,
      )
    }
  })

  it('aborts all concurrent warming tasks on cancelWarming and evicts L2 entries LRU when full', async () => {
    const store = new MemoryChunkStore()
    const gate = new PlaybackGate({ cooldownMs: 0 })
    let clock = 100
    // Sample frame JSON payload is ~35 bytes, cap at 1200 bytes (min allowed maxPersistentBytes is 1024).
    const payload = new Uint8Array(400).fill(7).buffer
    const cache = new PersistentScrubCache({
      store,
      gate,
      intervalSec: 0.5,
      maxPersistentBytes: 1200,
      now: () => {
        clock += 10
        return clock
      },
      encodeFrame: async () => payload,
      decodeFrame: async () => makeFakeFrame('big'),
    })

    await cache.persistBucket('m:evict', 0, makeFakeFrame('a'), payload)
    await cache.persistBucket('m:evict', 0.5, makeFakeFrame('b'), payload)
    await cache.persistBucket('m:evict', 1.0, makeFakeFrame('c'), payload)
    await cache.persistBucket('m:evict', 1.5, makeFakeFrame('d'), payload)

    assert.ok(cache.stats().persistentBytes <= 1200)
    assert.equal(cache.stats().persistentEntries, 3)
    const oldest = await store.get(scrubBucketKey('m:evict', 0))
    assert.equal(oldest ?? null, null)

    // Start two concurrent warm tasks behind a held gate, then cancelWarming().
    gate.setReason('scrub', true)
    const w1 = cache.warmMediaSequentially({
      mediaIdentity: 'm:c1',
      durationSec: 2,
      decodeAt: async () => makeFakeFrame('c1'),
    })
    const w2 = cache.warmMediaSequentially({
      mediaIdentity: 'm:c2',
      durationSec: 2,
      decodeAt: async () => makeFakeFrame('c2'),
    })
    await new Promise((resolve) => setTimeout(resolve, 15))
    cache.cancelWarming()
    gate.setReason('scrub', false)

    const [r1, r2] = await Promise.all([w1, w2])
    assert.equal(r1.aborted, true)
    assert.equal(r2.aborted, true)
    cache.dispose()
    assert.equal(cache.stats().memoryEntries, 0)
  })
})
