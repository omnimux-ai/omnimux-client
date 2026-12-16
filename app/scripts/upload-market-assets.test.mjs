import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildImmutableAssetKey,
  parseUploadArgs,
  rewriteAssetReferences,
  uploadAssets,
} from './upload-market-assets.mjs'

const silentLogger = { log: () => {}, error: () => {} }
const noSleep = async () => {}

test('buildImmutableAssetKey produces deterministic SHA-256[:12] keys and is idempotent', () => {
  const bytes = Buffer.from('mock-webp-bytes')
  const expectedHash = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  const first = buildImmutableAssetKey({ prefix: 'media', relPath: 'showcase/demo.webp', bytes })
  assert.equal(first.key, `media/showcase/demo-${expectedHash}.webp`)
  assert.equal(first.shortHash, expectedHash)

  const second = buildImmutableAssetKey({
    prefix: 'media',
    relPath: `showcase/demo-${expectedHash}.webp`,
    bytes,
  })
  assert.equal(second.key, first.key)
})

test('uploadAssets preserves legacy default key behavior when --immutable is not set', async t => {
  const root = mkdtempSync(join(tmpdir(), 'upload-market-legacy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'covers/home'), { recursive: true })
  writeFileSync(join(root, 'covers/home/sample.png'), 'png-bytes')

  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers })
    return new Response('', { status: 200 })
  }

  const res = await uploadAssets({
    dir: root,
    token: 'test-token',
    account: 'test-account',
    fetchImpl,
    sleep: noSleep,
    logger: silentLogger,
  })
  assert.equal(res.uploaded, 1)
  assert.equal(res.failed, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'PUT')
  assert.match(calls[0].url, /\/objects\/market\/covers\/home\/sample\.png$/)
  assert.equal(calls[0].headers['Cache-Control'], undefined)
})

test('uploadAssets immutable mode skips existing objects, retries transient PUT failures, verifies CDN bytes, writes manifest, and rewrites refs', async t => {
  const root = mkdtempSync(join(tmpdir(), 'upload-market-imm-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const assetsDir = join(root, 'assets')
  mkdirSync(join(assetsDir, 'showcase'), { recursive: true })
  const existingBytes = Buffer.from('existing-image-payload')
  const freshBytes = Buffer.from('fresh-image-payload')
  writeFileSync(join(assetsDir, 'showcase', 'already.webp'), existingBytes)
  writeFileSync(join(assetsDir, 'showcase', 'fresh.webp'), freshBytes)

  const docPath = join(root, 'README.md')
  writeFileSync(docPath, '![already](./showcase/already.webp)\n![fresh](showcase/fresh.webp)\n')

  const manifestOut = join(root, 'out', 'manifest.json')
  const existingKey = buildImmutableAssetKey({ prefix: 'media', relPath: 'showcase/already.webp', bytes: existingBytes }).key
  const freshKey = buildImmutableAssetKey({ prefix: 'media', relPath: 'showcase/fresh.webp', bytes: freshBytes }).key

  const seen = []
  let freshPutAttempts = 0
  let freshUploaded = false

  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET'
    seen.push({ method, url })

    if (method === 'HEAD' && url === `https://dl.omnimux.ai/${existingKey}`) {
      return new Response('', { status: 200, headers: { 'content-length': String(existingBytes.byteLength) } })
    }
    if (method === 'HEAD' && url === `https://dl.omnimux.ai/${freshKey}`) {
      if (!freshUploaded) return new Response('', { status: 404 })
      return new Response('', { status: 200, headers: { 'content-length': String(freshBytes.byteLength) } })
    }
    if (method === 'PUT' && url.endsWith(`/objects/${freshKey}`)) {
      freshPutAttempts += 1
      if (freshPutAttempts === 1) {
        throw new Error('UND_ERR_SOCKET')
      }
      assert.equal(init.headers['Cache-Control'], 'public, max-age=31536000, immutable')
      freshUploaded = true
      return new Response('', { status: 200 })
    }
    throw new Error(`Unexpected fetch ${method} ${url}`)
  }

  const res = await uploadAssets({
    dir: assetsDir,
    prefix: 'media',
    immutable: true,
    writeManifest: manifestOut,
    rewriteFiles: [docPath],
    token: 'tok',
    account: 'acc',
    fetchImpl,
    sleep: noSleep,
    logger: silentLogger,
  })

  assert.equal(res.uploaded, 1)
  assert.equal(res.skippedExisting, 1)
  assert.equal(res.verified, 2)
  assert.equal(res.failed, 0)
  assert.equal(freshPutAttempts, 2)
  assert.ok(!seen.some(item => item.method === 'PUT' && item.url.includes(existingKey)))

  const manifest = JSON.parse(readFileSync(manifestOut, 'utf8'))
  assert.equal(manifest.entries.length, 2)
  const rewritten = readFileSync(docPath, 'utf8')
  assert.match(rewritten, new RegExp(`https://dl\\.omnimux\\.ai/${existingKey}`))
  assert.match(rewritten, new RegExp(`https://dl\\.omnimux\\.ai/${freshKey}`))
})

test('uploadAssets fails verification when CDN Content-Length mismatches and performs no writes in dry-run', async t => {
  const root = mkdtempSync(join(tmpdir(), 'upload-market-verify-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bytes = Buffer.from('expected-16-bytes')
  writeFileSync(join(root, 'hero.webp'), bytes)

  const dryCalls = []
  const dryRes = await uploadAssets({
    dir: root,
    prefix: 'media',
    immutable: true,
    dryRun: true,
    fetchImpl: async (...args) => {
      dryCalls.push(args)
      return new Response('', { status: 200 })
    },
    sleep: noSleep,
    logger: silentLogger,
  })
  assert.equal(dryRes.dryRunCount, 1)
  assert.equal(dryCalls.length, 0)

  const failRes = await uploadAssets({
    dir: root,
    prefix: 'media',
    immutable: true,
    token: 'tok',
    account: 'acc',
    fetchImpl: async (url, init = {}) => {
      if (init.method === 'HEAD') {
        return new Response('', { status: 200, headers: { 'content-length': '99999' } })
      }
      return new Response('', { status: 200 })
    },
    sleep: noSleep,
    logger: silentLogger,
  })
  assert.equal(failRes.failed, 1)
  assert.equal(failRes.entries[0].status, 'verify-failed')
})

test('rewriteAssetReferences replaces whole path tokens without partial substring corruption and parseUploadArgs parses flags', () => {
  const { content, replacements } = rewriteAssetReferences(
    'a: ./img/a.png\nb: img/a.png.bak\nc: img/a.png\n',
    [{ relPath: 'img/a.png', url: 'https://dl.omnimux.ai/media/img/a-1234567890ab.png' }],
  )
  assert.equal(replacements, 2)
  assert.match(content, /^a: https:\/\/dl\.omnimux\.ai\/media\/img\/a-1234567890ab\.png/m)
  assert.match(content, /^b: img\/a\.png\.bak$/m)
  assert.match(content, /^c: https:\/\/dl\.omnimux\.ai\/media\/img\/a-1234567890ab\.png$/m)

  const parsed = parseUploadArgs(['--dir', 'd', '--prefix', 'media', '--immutable', '--dry-run', '--rewrite', 'README.md,docs/a.md'])
  assert.equal(parsed.prefix, 'media')
  assert.equal(parsed.immutable, true)
  assert.equal(parsed.dryRun, true)
  assert.deepEqual(parsed.rewriteFiles, ['README.md', 'docs/a.md'])
})
