import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createManagedMediaDirProvider, sniffManagedMediaMime } from '../../plugins/omnimux/lib/host-kit.js'
import { createLibraryMediaProvider } from '../../plugins/omnimux-assets/src/media-provider.js'
import { validateUploadPaths } from '../../plugins/omnimux-browser/src/upload-security.ts'
import { validateMotionRenderInput } from '../../plugins/omnimux-clip/src/motion/sceneValidator.js'
import { assertSafeLocalMediaPath, sniffMediaFormat } from '../../plugins/omnimux-influencer/src/media-security.js'
import { createInspirationMediaProvider } from '../../plugins/omnimux-inspiration/src/media-provider.js'
import { createProductMediaProvider } from '../../plugins/omnimux-products/src/media-provider.js'
import { sniffSafeMedia } from '../../plugins/omnimux-social/src/publish/media-store.js'
import { assertLocalVideo } from '../../plugins/omnimux-video/src/understand/pack-video.js'
import { createMediaResolver } from '../../plugins/omnimux/src/host/media-resolver.js'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])
const MP4 = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
])
const M4A = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00,
  0x4d, 0x34, 0x41, 0x20, 0x6d, 0x70, 0x34, 0x32,
])
const M4B = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x4d, 0x34, 0x42, 0x20, 0x00, 0x00, 0x00, 0x00,
  0x4d, 0x34, 0x42, 0x20, 0x69, 0x73, 0x6f, 0x6d,
])
const M4A_AVIF = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00,
  0x4d, 0x34, 0x41, 0x20, 0x61, 0x76, 0x69, 0x66,
])
const MP3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x54, 0x49, 0x54, 0x32])
const FLV = Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00])
const BAD_FLV = Buffer.from([0x46, 0x4c, 0x56, 0x02, 0xff, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00])
const AIFF = Buffer.from([0x46, 0x4f, 0x52, 0x4d, 0x00, 0x00, 0x00, 0x10, 0x41, 0x49, 0x46, 0x46, 0x43, 0x4f, 0x4d, 0x4d])
const BAD_AIFF = Buffer.from([0x46, 0x4f, 0x52, 0x4d, 0x00, 0x00, 0x00, 0x10, 0x57, 0x41, 0x56, 0x45, 0x00, 0x00, 0x00, 0x00])
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const HTML = Buffer.from('<!doctype html><html><body>not media</body></html>')

function makeRoot(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omx-media-matrix-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function readStream(opened) {
  const chunks = []
  for await (const chunk of opened.openRange(0, opened.size - 1)) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

test('unified mediaResolver matrix verifies assets, inspiration, products, and host-kit providers and leaks zero paths', async (t) => {
  const root = makeRoot(t)
  const assetDir = join(root, 'assets')
  const inspDir = join(root, 'inspiration', 'media')
  const prodDir = join(root, 'products', 'media')
  const clipDir = join(root, 'clip-exports')
  const outsideDir = join(root, 'outside')
  for (const d of [assetDir, inspDir, prodDir, clipDir, outsideDir]) mkdirSync(d, { recursive: true })

  const assetPng = join(assetDir, 'hero.png')
  const assetLink = join(assetDir, 'escape.png')
  const inspMp4 = join(inspDir, 'insp_1.mp4')
  const inspSvg = join(inspDir, 'fake.png')
  const prodFlv = join(prodDir, 'demo.flv')
  const prodAiff = join(prodDir, 'tone.aiff')
  const prodHtml = join(prodDir, 'bad.mp4')
  const clipMp3 = join(clipDir, 'bgm.mp3')
  const clipFlv = join(clipDir, 'out.flv')
  const clipAiff = join(clipDir, 'stem.aiff')
  const clipLink = join(clipDir, 'link.mp3')
  const outsideSecret = join(outsideDir, 'secret.png')
  const dirLink = join(clipDir, 'dirlink')

  writeFileSync(assetPng, PNG)
  writeFileSync(inspMp4, MP4)
  writeFileSync(inspSvg, SVG)
  writeFileSync(prodFlv, FLV)
  writeFileSync(prodAiff, AIFF)
  writeFileSync(prodHtml, HTML)
  writeFileSync(clipMp3, MP3)
  writeFileSync(clipFlv, FLV)
  writeFileSync(clipAiff, AIFF)
  writeFileSync(outsideSecret, PNG)
  symlinkSync(outsideSecret, assetLink)
  symlinkSync(outsideSecret, clipLink)
  symlinkSync(outsideDir, dirLink)

  const resolver = createMediaResolver()
  resolver.registerProvider(createLibraryMediaProvider({
    paths: { dir: assetDir, artifactsDir: join(assetDir, 'artifacts') },
    library: {
      resolveEntryPath(libraryAssetId, fileId) {
        if (libraryAssetId === 'ast_ok' && fileId === 'f_png') {
          return { absolutePath: assetPng, isDirectory: false }
        }
        if (libraryAssetId === 'ast_link' && fileId === 'f_link') {
          return { absolutePath: assetLink, isDirectory: false }
        }
        const err = new Error('not found')
        err.code = 'asset-not-found'
        throw err
      },
    },
    artifacts: { get: () => null },
  }))
  resolver.registerProvider(createInspirationMediaProvider({
    paths: { mediaDir: inspDir },
    store: {
      get(id) {
        if (id === 'insp_1') return { id: 'insp_1', local_paths: { video: inspMp4 } }
        if (id === 'insp_svg') return { id: 'insp_svg', local_paths: { video: inspSvg } }
        return null
      },
      readAll: () => [],
    },
  }))
  resolver.registerProvider(createProductMediaProvider({
    paths: { mediaDir: prodDir },
    library: {
      get(id) {
        if (id === 'prd_1') {
          return {
            id: 'prd_1',
            media: [
              { id: 'med_flv', real_path: prodFlv, visible: true },
              { id: 'med_aiff', real_path: prodAiff, visible: true },
              { id: 'med_bad', real_path: prodHtml, visible: true },
            ],
          }
        }
        return null
      },
    },
  }))
  resolver.registerProvider(createManagedMediaDirProvider({
    scope: 'clip-output',
    buckets: { exports: clipDir, snapshots: clipDir },
    bucketField: 'category',
  }))

  // Valid resolution & streaming integrity
  const okAsset = await resolver.open({ v: 1, scope: 'library-file', libraryAssetId: 'ast_ok', fileId: 'f_png' })
  assert.equal(okAsset.mimeType, 'image/png')
  assert.deepEqual(await readStream(okAsset), PNG)

  const okInsp = await resolver.open({ v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: 'video' })
  assert.equal(okInsp.mimeType, 'video/mp4')
  assert.deepEqual(await readStream(okInsp), MP4)

  const okProdFlv = await resolver.open({ v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_flv' })
  assert.equal(okProdFlv.mimeType, 'video/x-flv')
  assert.deepEqual(await readStream(okProdFlv), FLV)

  const okProdAiff = await resolver.open({ v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_aiff' })
  assert.equal(okProdAiff.mimeType, 'audio/aiff')
  assert.deepEqual(await readStream(okProdAiff), AIFF)

  for (const [name, expected] of [['bgm.mp3', 'audio/mpeg'], ['out.flv', 'video/x-flv'], ['stem.aiff', 'audio/aiff']]) {
    const res = await resolver.stat({ v: 1, scope: 'clip-output', category: 'exports', rel: name })
    assert.equal(res.status, 'ok')
    assert.equal(res.mimeType, expected)
  }

  // Denials: symlinks, traversal, outside, spoofed magic bytes
  assert.equal((await resolver.stat({ v: 1, scope: 'library-file', libraryAssetId: 'ast_link', fileId: 'f_link' })).status, 'access_denied')
  assert.equal((await resolver.stat({ v: 1, scope: 'inspiration-media', inspirationId: 'insp_svg', mediaKey: 'video' })).status, 'unsupported')
  assert.equal((await resolver.stat({ v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_bad' })).status, 'unsupported')
  assert.equal((await resolver.stat({ v: 1, scope: 'clip-output', category: 'exports', rel: 'link.mp3' })).status, 'access_denied')
  assert.equal((await resolver.stat({ v: 1, scope: 'clip-output', category: 'exports', rel: 'dirlink/secret.png' })).status, 'access_denied')
  await assert.rejects(
    () => resolver.stat({ v: 1, scope: 'clip-output', category: 'exports', rel: '../outside/secret.png' }),
    (err) => err?.code === 'invalid-media-handle',
  )

  // Spoofed FLV / AIFF rejected by host-kit sniffer
  assert.equal(sniffManagedMediaMime(BAD_FLV, 'bad.flv'), null)
  assert.equal(sniffManagedMediaMime(BAD_AIFF, 'bad.aiff'), null)
  assert.equal(sniffManagedMediaMime(FLV, 'ok.flv'), 'video/x-flv')
  assert.equal(sniffManagedMediaMime(AIFF, 'ok.aiff'), 'audio/aiff')

  // Path-denied never downgraded to not-managed and never discloses host root
  const deniedLink = await resolver.resolveReference(clipLink)
  assert.equal(deniedLink.ok, false)
  assert.equal(deniedLink.reason, 'path-denied')
  assert.equal(deniedLink.message.includes(root), false)

  const outsideRes = await resolver.resolveReference(outsideSecret)
  assert.equal(outsideRes.ok, false)
  assert.equal(outsideRes.reason, 'not-managed')
  assert.equal(outsideRes.message.includes(root), false)
})

test('consumer security parity matrix covers clip, video, influencer, browser, and social', async (t) => {
  const root = makeRoot(t)
  const managedDir = join(root, 'omnimux', 'products', 'media')
  mkdirSync(managedDir, { recursive: true })
  const secretEnv = join(managedDir, '.env')
  const gitCreds = join(managedDir, '.git-credentials')
  const indexJson = join(managedDir, 'index.json')
  const okPng = join(managedDir, 'ok.png')
  writeFileSync(secretEnv, 'KEY=secret')
  writeFileSync(gitCreds, 'https://token@example.invalid')
  writeFileSync(indexJson, '{"ok":true}')
  writeFileSync(okPng, PNG)

  // omnimux-clip sceneValidator rejects quoted Windows drive refs and POSIX @/ refs
  const baseMotion = {
    html: '<div>ok</div>',
    width: 640,
    height: 360,
    fps: 30,
    durationSec: 2,
  }
  assert.throws(
    () => validateMotionRenderInput({ ...baseMotion, assets: [{ alias: 'a', ref: '@"C:\\secret.png"' }] }),
    /must be a valid virtual media reference/,
  )
  assert.throws(
    () => validateMotionRenderInput({ ...baseMotion, assets: [{ alias: 'a', ref: '@"C:/secret.png"' }] }),
    /must be a valid virtual media reference/,
  )
  assert.throws(
    () => validateMotionRenderInput({ ...baseMotion, assets: [{ alias: 'a', ref: '@/etc/passwd' }] }),
    /must be a valid virtual media reference/,
  )

  // omnimux-video assertLocalVideo forwards sessionId/signal to mediaResolver
  let seenAuth = null
  let seenSignal = null
  const controller = new AbortController()
  await assert.rejects(
    () => assertLocalVideo('@inspiration/insp_check.mp4', {
      sessionId: 'sess-matrix',
      signal: controller.signal,
      mediaResolver: {
        async resolveReference(_ref, auth, signal) {
          seenAuth = auth
          seenSignal = signal
          return { ok: false, reason: 'path-denied', message: 'denied by policy' }
        },
      },
    }),
    /denied by policy/,
  )
  assert.equal(seenAuth?.sessionId, 'sess-matrix')
  assert.equal(seenSignal, controller.signal)

  // omnimux-influencer rejects audio-only M4A/M4B as video or image and blocks secret filenames
  assert.equal(sniffMediaFormat(M4A), null)
  assert.equal(sniffMediaFormat(M4B), null)
  assert.equal(sniffMediaFormat(M4A_AVIF), null)
  assert.equal(sniffMediaFormat(SVG), null)
  assert.equal(sniffMediaFormat(MP4)?.kind, 'video')
  await assert.rejects(() => assertSafeLocalMediaPath(gitCreds, 'image'))
  await assert.rejects(() => assertSafeLocalMediaPath(secretEnv, 'image'))

  // omnimux-browser upload-security blocks secrets and non-media inside managed dirs
  assert.throws(() => validateUploadPaths([secretEnv], { dshHome: root }))
  assert.throws(() => validateUploadPaths([gitCreds], { dshHome: root }))
  assert.throws(() => validateUploadPaths([indexJson], { dshHome: root }))
  assert.deepEqual(validateUploadPaths([okPng], { dshHome: root }), [okPng])

  // omnimux-social media-store rejects audio-only M4A/M4B and SVG as video/image
  assert.equal(sniffSafeMedia(M4A), null)
  assert.equal(sniffSafeMedia(M4B), null)
  assert.equal(sniffSafeMedia(M4A_AVIF), null)
  assert.equal(sniffSafeMedia(SVG), null)
  assert.equal(sniffSafeMedia(MP4)?.kind, 'video')
})
