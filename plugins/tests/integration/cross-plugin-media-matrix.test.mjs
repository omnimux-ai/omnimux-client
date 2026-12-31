import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createManagedMediaDirProvider, sniffManagedMediaMime } from '../../plugins/omnimux/lib/host-kit.js'
import { createMediaViewerStore, MEDIA_VIEWER_STORAGE_KEY } from '../../packages/client-shared/src/media-viewer-store.js'
import { submitDirectMediaGeneration } from '../../plugins/omnimux-viewer/src/media-viewer/direct-submit.js'
import { runGenerationTask } from '../../plugins/omnimux-viewer/src/media-viewer/generation-runner.js'
import { mountHostInjectedRoutes } from '../../plugins/omnimux/src/host/http-wiring.js'
import { clearGatewayUploadCache } from '../../plugins/omnimux/src/media/gateway-upload.js'
import { Readable } from 'node:stream'
import { createLibraryMediaProvider } from '../../plugins/omnimux-assets/src/media-provider.js'
import { validateUploadPaths } from '../../plugins/omnimux-browser/src/upload-security.ts'
import { validateMotionRenderInput } from '../../plugins/omnimux-clip/src/motion/sceneValidator.js'
import { resolveAuthorizedMediaDigest } from '../../plugins/omnimux-clip/src/media/resolveToolMedia.js'
import { createInfluencerGatewayService } from '../../plugins/omnimux-influencer/src/gateway-service.js'
import { assertSafeLocalMediaPath, sniffMediaFormat } from '../../plugins/omnimux-influencer/src/media-security.js'
import { createInspirationMediaProvider } from '../../plugins/omnimux-inspiration/src/media-provider.js'
import { createProductMediaProvider } from '../../plugins/omnimux-products/src/media-provider.js'
import { sniffSafeMedia } from '../../plugins/omnimux-social/src/publish/media-store.js'
import { assertLocalVideo } from '../../plugins/omnimux-video/src/understand/pack-video.js'
import { createMediaResolver } from '../../plugins/omnimux/src/host/media-resolver.js'
import { OmnimuxError } from '../../plugins/omnimux/src/errors/omnimux-error.js'
import { createInfluencerApi } from '../../plugins/omnimux/src/official/influencer.js'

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

test('producer-to-consumer virtual handle handoff matrix ensures clip, video, and hub resolver parity with zero path leaks', async (t) => {
  const root = makeRoot(t)
  const cwd = join(root, 'workspace')
  const assetDir = join(root, 'assets')
  const inspDir = join(root, 'inspiration', 'media')
  const prodDir = join(root, 'products', 'media')
  const outsideDir = join(root, 'outside')
  for (const d of [cwd, assetDir, inspDir, prodDir, outsideDir]) mkdirSync(d, { recursive: true })

  const inspMp4 = join(inspDir, 'insp_handoff.mp4')
  const inspEscapeMp4 = join(inspDir, 'insp_escape.mp4')
  const astPng = join(assetDir, 'ast_handoff.png')
  const astMp4 = join(assetDir, 'ast_video.mp4')
  const prdMp4 = join(prodDir, 'prd_handoff.mp4')
  const prdSpoofMp4 = join(prodDir, 'prd_spoof.mp4')
  const cwdMp4 = join(cwd, 'session-clip.mp4')
  const outsideMp4 = join(outsideDir, 'outside.mp4')

  writeFileSync(inspMp4, MP4)
  writeFileSync(astPng, PNG)
  writeFileSync(astMp4, MP4)
  writeFileSync(prdMp4, MP4)
  writeFileSync(prdSpoofMp4, HTML)
  writeFileSync(cwdMp4, MP4)
  writeFileSync(outsideMp4, MP4)
  symlinkSync(outsideMp4, inspEscapeMp4)

  const mp4Sha = createHash('sha256').update(MP4).digest('hex')
  const pngSha = createHash('sha256').update(PNG).digest('hex')

  const assets = new Map([
    ['ast_handoff', {
      id: 'ast_handoff',
      name: 'Hero PNG',
      type: 'image',
      cover_file_id: 'f_png',
      files: [{ id: 'f_png', kind: 'image', real_path: astPng, original_name: 'ast_handoff.png' }],
    }],
    ['ast_video', {
      id: 'ast_video',
      name: 'Hero Video',
      type: 'video',
      cover_file_id: 'f_mp4',
      files: [{ id: 'f_mp4', kind: 'video', real_path: astMp4, original_name: 'ast_video.mp4' }],
    }],
  ])

  const resolver = createMediaResolver()
  resolver.registerProvider(createLibraryMediaProvider({
    paths: { dir: assetDir, artifactsDir: join(assetDir, 'artifacts') },
    library: {
      getView: (id) => assets.get(id) ?? null,
      list: () => [...assets.values()],
      resolveEntryPath(libraryAssetId, fileId) {
        if (libraryAssetId === 'ast_handoff' && fileId === 'f_png') return { absolutePath: astPng, isDirectory: false }
        if (libraryAssetId === 'ast_video' && fileId === 'f_mp4') return { absolutePath: astMp4, isDirectory: false }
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
        if (id === 'insp_handoff') return { id: 'insp_handoff', local_paths: { video: inspMp4 } }
        if (id === 'insp_escape') return { id: 'insp_escape', local_paths: { video: inspEscapeMp4 } }
        return null
      },
      readAll: () => [
        { id: 'insp_handoff', local_paths: { video: inspMp4 } },
        { id: 'insp_escape', local_paths: { video: inspEscapeMp4 } },
      ],
    },
  }))
  resolver.registerProvider(createProductMediaProvider({
    paths: { mediaDir: prodDir },
    library: {
      get(id) {
        if (id === 'prd_handoff') {
          return { id: 'prd_handoff', media: [{ id: 'med_mp4', real_path: prdMp4, visible: true }] }
        }
        if (id === 'prd_spoof') {
          return { id: 'prd_spoof', media: [{ id: 'med_spoof', real_path: prdSpoofMp4, visible: true }] }
        }
        return null
      },
    },
  }))

  const clipDeps = {
    cwd,
    sessionId: 'sess-handoff',
    session: { deriveMessages: () => [] },
    store: { load: () => { throw new Error('unexpected project store load') } },
    getMediaResolver: () => resolver,
  }

  // Positive parity across Hub mediaResolver, omnimux-clip, and omnimux-video
  for (const [ref, expectedSha, expectedMime, checkVideo] of [
    ['@inspiration/insp_handoff', mp4Sha, 'video/mp4', true],
    [inspMp4, mp4Sha, 'video/mp4', true],
    ['@asset/ast_handoff', pngSha, 'image/png', false],
    ['@asset/ast_video', mp4Sha, 'video/mp4', true],
    ['@product/prd_handoff', mp4Sha, 'video/mp4', true],
  ]) {
    const resolved = await resolver.resolveReference(ref, { sessionId: 'sess-handoff' })
    assert.equal(resolved.ok, true, `resolver should accept ${ref}: ${JSON.stringify(resolved)}`)
    const opened = await resolver.open(resolved.handle)
    assert.equal(opened.mimeType, expectedMime)
    const clipDigest = await resolveAuthorizedMediaDigest({ path: ref }, clipDeps)
    assert.equal(clipDigest.sha256, expectedSha, `clip digest mismatch for ${ref}`)
    if (checkVideo) {
      const vid = await assertLocalVideo(ref, { sessionId: 'sess-handoff', mediaResolver: resolver })
      assert.equal(vid.bytes, MP4.length)
      assert.equal(vid.kind, 'path')
    }
  }

  // Workspace-local video resolves cleanly in clip_look_media path resolver
  const localDigest = await resolveAuthorizedMediaDigest({ path: 'session-clip.mp4' }, clipDeps)
  assert.equal(localDigest.sha256, mp4Sha)

  // Negative parity: outside path, symlink escape, spoofed payload, and raw POSIX escape must fail without leaking host root
  const outsideResolved = await resolver.resolveReference(outsideMp4, { sessionId: 'sess-handoff' })
  assert.equal(outsideResolved.ok, false)
  assert.equal(String(outsideResolved.message || '').includes(root), false)
  await assert.rejects(
    () => resolveAuthorizedMediaDigest({ path: outsideMp4 }, clipDeps),
    (err) => !String(err?.message || '').includes(root),
  )

  const escapeDenied = await resolver.resolveReference('@inspiration/insp_escape', { sessionId: 'sess-handoff' })
  assert.equal(escapeDenied.ok, false, 'resolver must reject symlink escape @inspiration/insp_escape')
  assert.equal(String(escapeDenied.message || '').includes(root), false, 'resolver leaked root for @inspiration/insp_escape')
  await assert.rejects(
    () => resolveAuthorizedMediaDigest({ path: '@inspiration/insp_escape' }, clipDeps),
    (err) => !String(err?.message || '').includes(root),
  )
  await assert.rejects(
    () => assertLocalVideo('@inspiration/insp_escape', { sessionId: 'sess-handoff', mediaResolver: resolver }),
    (err) => !String(err?.message || '').includes(root),
  )

  // Product resolveReference verifies ownership & extension allowlist; magic-byte sniffing runs in stat()/open()
  // and in omnimux-clip's resolveAuthorizedMediaDigest (which calls resolver.stat()).
  // Note: omnimux-video assertLocalVideo currently validates extension & file stat only (tracked separately).
  const spoofResolved = await resolver.resolveReference('@product/prd_spoof', { sessionId: 'sess-handoff' })
  assert.equal(spoofResolved.ok, true, 'product resolveReference is ownership+extension scoped; stat/open enforces magic bytes')
  assert.equal((await resolver.stat(spoofResolved.handle)).status, 'unsupported')
  await assert.rejects(
    () => resolver.open(spoofResolved.handle),
    (err) => !String(err?.message || '').includes(root),
  )
  await assert.rejects(
    () => resolveAuthorizedMediaDigest({ path: '@product/prd_spoof' }, clipDeps),
    (err) => !String(err?.message || '').includes(root),
  )

  await assert.rejects(
    () => resolveAuthorizedMediaDigest({ path: '@/etc/passwd' }, clipDeps),
    (err) => !String(err?.message || '').includes(root),
  )
  await assert.rejects(
    () => assertLocalVideo('@/etc/passwd', { sessionId: 'sess-handoff', mediaResolver: resolver }),
    (err) => !String(err?.message || '').includes(root),
  )
})

test('desktop dsh-app://app direct submission and legacy retry work end-to-end through real mountHostInjectedRoutes', async (t) => {
  clearGatewayUploadCache()
  const prevHome = process.env.DSH_HOME
  const prevWindow = globalThis.window
  const prevFileReader = globalThis.FileReader
  const prevFetch = globalThis.fetch
  const tempHome = makeRoot(t)
  process.env.DSH_HOME = tempHome
  t.after(() => {
    clearGatewayUploadCache()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevFileReader === undefined) delete globalThis.FileReader
    else globalThis.FileReader = prevFileReader
    globalThis.fetch = prevFetch
  })

  const generationsDir = join(tempHome, 'omnimux', 'generations')
  mkdirSync(generationsDir, { recursive: true })
  const mediaResolver = createMediaResolver()
  mediaResolver.registerProvider(createManagedMediaDirProvider({
    scope: 'hub-generation',
    roots: generationsDir,
    urlPrefix: '/omnimux/api/media/file?name=',
  }))

  const routes = new Map()
  const connection = { requestRejection: () => undefined }
  const hostCtx = {
    inject(deps, callback) {
      if (Array.isArray(deps) && deps.length === 1 && deps.at(0) === 'webServer') {
        callback({
          webServer: {
            register(def) {
              routes.set(def.path, def)
              return () => { routes.delete(def.path) }
            },
          },
          effect(factory) { factory() },
          get(name) {
            if (name === 'connection') return connection
            if (name === 'mediaResolver') return mediaResolver
            return undefined
          },
        })
      }
    },
    get(name) {
      if (name === 'connection') return connection
      if (name === 'mediaResolver') return mediaResolver
      return undefined
    },
  }

  const fakeStore = { resolve: async () => 'sk-matrix-fixture', read: async () => undefined, write: async () => {} }
  mountHostInjectedRoutes(hostCtx, {
    hub: {
      media: undefined,
      gate: undefined,
      official: { mount: false },
      apps: { bundledDir: '' },
    },
    store: fakeStore,
    hubEvents: { emit() {} },
    mailbox: {},
    httpDeps: {
      hub: {
        media: undefined,
        gate: undefined,
        official: { mount: false },
        apps: { bundledDir: '' },
      },
      store: fakeStore,
      identity: {},
      siteBaseUrl: 'https://omnimux.ai',
      homeDir: tempHome,
      profile: 'test',
      appsStore: { view: () => ({ apps: [] }) },
      tabsStore: { remove() {} },
      hubEvents: { emit() {} },
      getCredentials: () => ({ resolve: async () => ({ value: 'sk-matrix-fixture' }) }),
      resolveOfficialApiKey: async () => 'sk-matrix-fixture',
      getConnection: () => connection,
    },
    ffmpegResolver: null,
    mediaResolver,
    sessionModelPreference: {},
    readReferenceStorageConfig: () => undefined,
  })

  const storageEntries = new Map()
  globalThis.window = {
    location: { origin: 'dsh-app://app' },
    localStorage: {
      getItem: (key) => (storageEntries.has(key) ? storageEntries.get(key) : null),
      setItem: (key, val) => { storageEntries.set(key, String(val)) },
      removeItem: (key) => { storageEntries.delete(key) },
    },
  }
  const pngDataUrl = `data:image/png;base64,${PNG.toString('base64')}`
  const jpegBytes = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
    0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
    0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
  ])
  const jpegDataUrl = `data:image/jpeg;base64,${jpegBytes.toString('base64')}`
  globalThis.FileReader = class MockReader {
    readAsDataURL(file) {
      this.result = file?.type === 'image/jpeg' ? jpegDataUrl : pngDataUrl
      this.onload?.()
    }
  }

  let gatewayUploads = 0
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.endsWith('/files/upload/presign')) {
      return new Response(JSON.stringify({ msg: 'not supported' }), {
        status: 501,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.endsWith('/files/upload/stream')) {
      gatewayUploads += 1
      return new Response(JSON.stringify({
        data: { file_url: `https://assets.example.test/e2e-${gatewayUploads}.png` },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url.includes('/images/')) {
      return new Response(JSON.stringify({
        data: [{ b64_json: PNG.toString('base64') }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error(`unexpected gateway fetch: ${url}`)
  }

  const forwardedGenerateBodies = []
  const routeFetch = async (url, init) => {
    const route = routes.get(String(url))
    assert.ok(route, `expected route for ${url}`)
    const rawBody = String(init?.body || '{}')
    if (String(url) === '/omnimux/api/media/generate') {
      forwardedGenerateBodies.push(JSON.parse(rawBody))
    }
    const req = Readable.from([Buffer.from(rawBody)])
    req.method = init?.method || 'POST'
    req.url = String(url)
    req.headers = { 'content-type': 'application/json' }
    let status = 0
    let body = ''
    await route.handler(req, {
      writeHead(code) { status = code },
      end(text) { body = text || '' },
    })
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => JSON.parse(body || '{}'),
    }
  }

  // Flow 1: fresh desktop 2-image reference submission
  const store = createMediaViewerStore()
  const submitResult = await submitDirectMediaGeneration({
    store,
    sessionId: 'sess-desktop-e2e',
    fetchImpl: routeFetch,
    payload: {
      prompt: 'desktop two refs',
      kind: 'image',
      operation: 'image_to_image',
      activeOperation: {
        id: 'image_to_image',
        inputs: [{ slot: 'reference_image', type: 'image', role: 'reference' }],
      },
      model: 'muse-image',
      channel: 'pool',
      params: { aspectRatio: '9:16', batch: 1 },
      assets: [
        { type: 'image', slot: 'reference_image', role: 'reference', file: { name: 'a.png', type: 'image/png', size: PNG.length } },
        { type: 'image', slot: 'reference_image', role: 'reference', file: { name: 'b.jpg', type: 'image/jpeg', size: jpegBytes.length } },
      ],
    },
  })
  assert.equal(submitResult.ok, true)
  assert.equal(submitResult.completedCount, 1)
  assert.equal(submitResult.failedCount, 0)
  assert.equal(gatewayUploads, 2)
  const freshRefs = forwardedGenerateBodies.at(0).references
  assert.equal(freshRefs.length, 2)
  for (const ref of freshRefs) {
    assert.equal(ref.url.startsWith('/omnimux/api/media/file?name=refs%2F'), true)
    assert.equal(ref.pathOrUrl, ref.url)
  }

  // Flow 2: pre-existing failed card persisted with legacy dsh-app://app prefix
  const persistedUrl = freshRefs.at(0).url
  storageEntries.set(MEDIA_VIEWER_STORAGE_KEY, JSON.stringify({
    mediaList: [
      {
        id: 'm_legacy_card',
        type: 'image',
        status: 'failed',
        requestKey: 'm_legacy_card',
        requestReplayable: true,
        failure: { reason: '生成失败，请稍后重试', retryable: true },
        request: {
          prompt: 'legacy card retry',
          kind: 'image',
          model: 'muse-image',
          channel: 'pool',
          operation: 'image_to_image',
          references: [
            {
              slot: 'reference_image',
              type: 'image',
              role: 'reference',
              url: `dsh-app://app${persistedUrl}`,
              pathOrUrl: `dsh-app://app${persistedUrl}`,
            },
          ],
        },
      },
    ],
  }))
  const reloadedStore = createMediaViewerStore()
  await runGenerationTask('m_legacy_card', { store: reloadedStore, fetchImpl: routeFetch })
  const retriedItem = reloadedStore.getSnapshot().mediaList.find((item) => item.id === 'm_legacy_card')
  assert.equal(retriedItem.status, 'completed')
  const retryRefs = forwardedGenerateBodies.at(1).references
  assert.equal(retryRefs.at(0).url, persistedUrl)
  assert.equal(retryRefs.at(0).pathOrUrl, persistedUrl)
})

test('influencer_inspect_video and createInfluencerApi upload managed media across all DSH_HOME scopes and preserve forbidden-path', async (t) => {
  const prevDshHome = process.env.DSH_HOME
  const dshHome = makeRoot(t)
  process.env.DSH_HOME = dshHome
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
  })

  const inspMediaDir = join(dshHome, 'omnimux', 'inspirations', 'media')
  const inspVideosDir = join(inspMediaDir, 'videos')
  mkdirSync(inspVideosDir, { recursive: true })
  const inspVideoPath = join(inspVideosDir, 'video_insp_repro_01.mp4')
  writeFileSync(inspVideoPath, MP4)

  const managedVideoSubpaths = [
    'omnimux/inspirations/media/videos',
    'omnimux/clip/exports',
    'omnimux/clip/snapshots',
    'omnimux/workflow/media',
    'omnimux/influencer/cache',
    'omnimux/influencer/uploads',
    'omnimux/influencer/outputs',
    'omnimux/generations',
  ]
  const managedImageSubpaths = [
    'omnimux/assets/data/files',
    'omnimux/assets/artifacts',
    'omnimux/products/media',
    'omnimux/tiktok-selection/assets',
    'omnimux/social/media/objects',
    'omnimux/social/media/evidence',
  ]

  const gatewayCalls = []
  const fakeClient = {
    withPat: async (path, init = {}) => {
      gatewayCalls.push({ path, method: init.method, body: init.body })
      if (path === '/api/v1/files/upload/stream') {
        const uploadKind = init.body?.get?.('upload_path') || 'photos'
        return {
          success: true,
          data: {
            file_id: `f_${gatewayCalls.length}`,
            file_url: `https://cdn.example.com/uploads/${uploadKind}/sample_${gatewayCalls.length}.bin`,
          },
        }
      }
      if (path === '/api/influencer/v1/videos/inspect') {
        return { success: true, data: { ok: true, mode: init.body?.mode, video_url: init.body?.video_url } }
      }
      throw new Error(`unexpected gateway path: ${path}`)
    },
    withPatRaw: async () => {
      throw new Error('unexpected withPatRaw call')
    },
  }

  const realApi = createInfluencerApi({ client: fakeClient, siteBaseUrl: 'https://omnimux.ai' })
  const resolver = createMediaResolver()
  resolver.registerProvider(createInspirationMediaProvider({
    paths: { mediaDir: inspMediaDir },
    store: {
      get(id) {
        if (id === 'insp_repro_01') {
          return { id: 'insp_repro_01', title: 'Sample clip', local_paths: { video: inspVideoPath } }
        }
        return null
      },
      readAll: () => [],
    },
  }))

  const services = new Map([
    ['mediaResolver', resolver],
    ['omnimuxInfluencer', realApi],
  ])
  const influencerService = createInfluencerGatewayService({
    home: dshHome,
    getService: (serviceName) => services.get(serviceName),
  })

  // Real chain: @inspiration/<id> -> mediaResolver -> assertSafeLocalMediaPath -> createInfluencerApi.uploadLocalFile -> inspectVideo
  const inspectResult = await influencerService.inspectVideo({
    mode: 'recreate',
    video_url: '@inspiration/insp_repro_01',
  })
  assert.equal(inspectResult.ok, true)
  assert.equal(inspectResult.mode, 'recreate')
  assert.match(inspectResult.video_url, /^https:\/\/cdn\.example\.com\/uploads\/videos\//)
  assert.equal(gatewayCalls.at(0)?.path, '/api/v1/files/upload/stream')
  assert.equal(gatewayCalls.at(1)?.path, '/api/influencer/v1/videos/inspect')

  // All 14 managed media roots must stay consistent between media-security.js and official/influencer.js
  for (const subpath of managedVideoSubpaths) {
    const dir = join(dshHome, subpath)
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, 'sample.mp4')
    writeFileSync(filePath, MP4)
    const checked = await assertSafeLocalMediaPath(filePath, 'video')
    const uploaded = await realApi.uploadLocalFile(checked.physicalPath, { uploadPath: 'videos' })
    assert.match(uploaded.file_url, /^https:\/\/cdn\.example\.com\/uploads\/videos\//)
  }
  for (const subpath of managedImageSubpaths) {
    const dir = join(dshHome, subpath)
    mkdirSync(dir, { recursive: true })
    const filePath = join(dir, 'sample.png')
    writeFileSync(filePath, PNG)
    const checked = await assertSafeLocalMediaPath(filePath, 'image')
    const uploaded = await realApi.uploadLocalFile(checked.physicalPath, { uploadPath: 'photos' })
    assert.match(uploaded.file_url, /^https:\/\/cdn\.example\.com\/uploads\/photos\//)
  }

  // Unmanaged paths inside DSH_HOME (even with valid image magic bytes) and escapes must fail closed without leaking host paths
  const unmanagedAssetRoot = join(dshHome, 'omnimux', 'assets')
  mkdirSync(unmanagedAssetRoot, { recursive: true })
  const unmanagedPng = join(unmanagedAssetRoot, 'stray.png')
  writeFileSync(unmanagedPng, PNG)
  const authJson = join(dshHome, 'auth.json')
  writeFileSync(authJson, JSON.stringify({ token: 'fake' }))
  const symlinkEscape = join(inspVideosDir, 'escape.mp4')
  symlinkSync(inspVideoPath, symlinkEscape)
  const fakePng = join(inspMediaDir, 'disguised.png')
  writeFileSync(fakePng, SVG)

  for (const denied of [unmanagedPng, authJson, symlinkEscape]) {
    await assert.rejects(
      () => realApi.uploadLocalFile(denied, { uploadPath: denied.endsWith('.mp4') ? 'videos' : 'photos' }),
      (err) => {
        assert.equal(err?.code, 'forbidden-path')
        assert.equal(err?.status, 403)
        assert.equal(String(err?.message || '').includes(dshHome), false)
        return true
      },
    )
  }
  await assert.rejects(
    () => realApi.uploadLocalFile(fakePng, { uploadPath: 'photos' }),
    (err) => err?.code === 'unsupported-media-type' && err?.status === 415,
  )

  // mapCloudError must preserve forbidden-path instead of remapping HTTP 403 to needs-omnimux
  const policyDeniedServices = new Map([
    ['omnimuxInfluencer', {
      getSiteBaseUrl: () => 'https://omnimux.ai',
      uploadLocalFile: async () => {
        throw new OmnimuxError('forbidden-path', 'Upload path inside DSH home must reside in managed media storage', { status: 403 })
      },
    }],
  ])
  const policyDeniedService = createInfluencerGatewayService({
    home: dshHome,
    getService: (serviceName) => policyDeniedServices.get(serviceName),
  })
  await assert.rejects(
    () => policyDeniedService.inspectVideo({ mode: 'recreate', video_url: inspVideoPath }),
    (err) => err?.code === 'forbidden-path' && err?.status === 403,
  )
})
