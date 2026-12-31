import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import test from 'node:test'
import fc from 'fast-check'
import { ClipDomainError } from '../errors.js'
import { resolveAuthorizedMediaFile, waitForWritableDrain } from './resolveToolMedia.js'

function createSlowWritable(highWaterMark = 16) {
  const chunks = []
  const stream = new Writable({
    highWaterMark,
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk))
      setImmediate(callback)
    },
  })
  return { stream, chunks }
}

test('waitForWritableDrain removes all listeners across repeated backpressure waits without warnings', async (t) => {
  const warnings = []
  const onWarning = (warning) => {
    if (warning?.name === 'MaxListenersExceededWarning') {
      warnings.push(String(warning.message || warning))
    }
  }
  process.on('warning', onWarning)
  t.after(() => process.off('warning', onWarning))

  const { stream, chunks } = createSlowWritable(16)
  for (let i = 0; i < 40; i += 1) {
    const payload = Buffer.alloc(32, i)
    if (!stream.write(payload)) {
      await waitForWritableDrain(stream)
    }
    assert.equal(stream.listenerCount('error'), 0, `error listener leaked after chunk ${i}`)
    assert.equal(stream.listenerCount('drain'), 0, `drain listener leaked after chunk ${i}`)
    assert.equal(stream.listenerCount('close'), 0, `close listener leaked after chunk ${i}`)
  }
  stream.end()
  assert.equal(warnings.length, 0, `unexpected MaxListenersExceededWarning: ${warnings.join('; ')}`)
  assert.equal(Buffer.concat(chunks).length, 40 * 32)
})

test('waitForWritableDrain rejects cleanly on error, close, and abort with zero lingering listeners', async () => {
  // Error during backpressure
  {
    const stream = new Writable({
      highWaterMark: 8,
      write(_chunk, _encoding, _callback) {
        // Hold write open to keep stream backpressured until error is emitted.
      },
    })
    assert.equal(stream.write(Buffer.alloc(16)), false)
    const pending = waitForWritableDrain(stream)
    stream.emit('error', new Error('disk full'))
    await assert.rejects(() => pending, /disk full/)
    assert.equal(stream.listenerCount('drain'), 0)
    assert.equal(stream.listenerCount('error'), 0)
    assert.equal(stream.listenerCount('close'), 0)
    stream.destroy()
  }

  // Premature close during backpressure
  {
    const stream = new Writable({
      highWaterMark: 8,
      write(_chunk, _encoding, _callback) {},
    })
    assert.equal(stream.write(Buffer.alloc(16)), false)
    const pending = waitForWritableDrain(stream)
    stream.emit('close')
    await assert.rejects(() => pending, /closed before draining/)
    assert.equal(stream.listenerCount('drain'), 0)
    assert.equal(stream.listenerCount('error'), 0)
    assert.equal(stream.listenerCount('close'), 0)
    stream.destroy()
  }

  // AbortSignal cancellation during backpressure
  {
    const controller = new AbortController()
    const stream = new Writable({
      highWaterMark: 8,
      write(_chunk, _encoding, _callback) {},
    })
    assert.equal(stream.write(Buffer.alloc(16)), false)
    const pending = waitForWritableDrain(stream, controller.signal)
    controller.abort()
    await assert.rejects(
      () => pending,
      (err) => err instanceof ClipDomainError && err.code === 'canceled',
    )
    assert.equal(stream.listenerCount('drain'), 0)
    assert.equal(stream.listenerCount('error'), 0)
    assert.equal(stream.listenerCount('close'), 0)
    stream.destroy()
  }

  // Pre-aborted signal, pre-destroyed, pre-ended, and errored streams
  {
    const preAborted = AbortSignal.abort(new Error('already stopped'))
    const { stream } = createSlowWritable(8)
    await assert.rejects(
      () => waitForWritableDrain(stream, preAborted),
      (err) => err instanceof ClipDomainError && err.code === 'canceled',
    )
    stream.end()
  }
  {
    const { stream } = createSlowWritable(8)
    stream.end()
    await assert.rejects(() => waitForWritableDrain(stream), /closed before draining/)
  }
  {
    const { stream } = createSlowWritable(8)
    stream.destroy()
    await assert.rejects(() => waitForWritableDrain(stream), /closed before draining/)
  }
  {
    const stream = new Writable({
      autoDestroy: false,
      highWaterMark: 8,
      write(_chunk, _encoding, callback) { callback(new Error('write boom')) },
    })
    stream.on('error', () => {})
    stream.write(Buffer.alloc(16))
    await new Promise((resolve) => setImmediate(resolve))
    await assert.rejects(() => waitForWritableDrain(stream), /write boom/)
    stream.destroy()
  }
})

test('waitForWritableDrain removes AbortSignal listeners across repeated normal drains', async () => {
  const controller = new AbortController()
  const { stream } = createSlowWritable(8)
  for (let i = 0; i < 20; i += 1) {
    if (!stream.write(Buffer.alloc(16, i & 0xff))) {
      await waitForWritableDrain(stream, controller.signal)
    }
    assert.equal(stream.listenerCount('drain'), 0)
    assert.equal(stream.listenerCount('error'), 0)
    assert.equal(stream.listenerCount('close'), 0)
  }
  stream.end()
})

test('resolveAuthorizedMediaFile materializes multi-chunk streams with zero listener leak warnings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'clip-drain-e2e-'))
  const warnings = []
  const onWarning = (warning) => {
    if (warning?.name === 'MaxListenersExceededWarning') {
      warnings.push(String(warning.message || warning))
    }
  }
  process.on('warning', onWarning)
  t.after(async () => {
    process.off('warning', onWarning)
    await rm(root, { recursive: true, force: true })
  })

  const chunkCount = 30
  const chunkSize = 64 * 1024
  const expectedChunks = Array.from({ length: chunkCount }, (_, i) => Buffer.alloc(chunkSize, (i * 13) & 0xff))
  const expectedBytes = Buffer.concat(expectedChunks)
  const expectedSha = createHash('sha256').update(expectedBytes).digest('hex')

  const canonicalHandle = {
    v: 1,
    scope: 'library-file',
    libraryAssetId: 'ast_drain_test',
    fileId: 'fil_drain_test',
    sha256: expectedSha,
  }
  const resolver = {
    async stat() {
      return {
        status: 'ok',
        canonicalHandle,
        currentSha256: expectedSha,
        mimeType: 'video/mp4',
        size: expectedBytes.length,
        displayName: 'large-fixture.mp4',
      }
    },
    async open() {
      return {
        canonicalHandle,
        sha256: expectedSha,
        size: expectedBytes.length,
        mimeType: 'video/mp4',
        displayName: 'large-fixture.mp4',
        async *openRange() {
          for (const chunk of expectedChunks) {
            yield chunk
          }
        },
      }
    },
  }

  const resolved = await resolveAuthorizedMediaFile(
    { libraryAssetId: 'ast_drain_test', fileId: 'fil_drain_test' },
    {
      paths: { tmpDir: root },
      sessionId: 'sess-drain',
      getMediaResolver: () => resolver,
    },
  )
  try {
    assert.equal(resolved.sha256, expectedSha)
    assert.equal(resolved.size, expectedBytes.length)
    const diskBytes = await readFile(resolved.filePath)
    assert.equal(diskBytes.length, expectedBytes.length)
    assert.equal(createHash('sha256').update(diskBytes).digest('hex'), expectedSha)
    assert.equal(warnings.length, 0, `unexpected warnings: ${warnings.join('; ')}`)
  } finally {
    await resolved.cleanup()
  }
})

test('waitForWritableDrain property: zero listener accumulation for 1..50 chunks', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 50 }), async (count) => {
      const { stream, chunks } = createSlowWritable(8)
      for (let i = 0; i < count; i += 1) {
        if (!stream.write(Buffer.alloc(16, i & 0xff))) {
          await waitForWritableDrain(stream)
        }
        assert.equal(stream.listenerCount('error'), 0)
        assert.equal(stream.listenerCount('drain'), 0)
        assert.equal(stream.listenerCount('close'), 0)
      }
      stream.end()
      assert.equal(Buffer.concat(chunks).length, count * 16)
    }),
    { numRuns: 20, seed: 20261230 },
  )
})
