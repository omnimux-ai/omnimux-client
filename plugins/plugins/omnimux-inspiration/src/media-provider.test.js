import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createLocalStore } from './local-store.js'
import { apply as applyInspiration } from './index.js'
import { createInspirationMediaProvider, resolveInspirationManagedMedia } from './media-provider.js'
import { resolveInspirationPaths } from './paths.js'
import { createRivalAccountsStore } from './rival/rival-accounts-store.js'
import { resolveRivalPaths } from './rival/rival-paths.js'

const temps = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})

function makeWorkspace() {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-inspiration-media-provider-'))
  temps.push(home)
  const paths = resolveInspirationPaths({ homeDir: home })
  mkdirSync(paths.videosDir, { recursive: true })
  mkdirSync(paths.coversDir, { recursive: true })
  mkdirSync(paths.imagesDir, { recursive: true })
  const rivalPaths = resolveRivalPaths({ paths })
  mkdirSync(rivalPaths.videosDir, { recursive: true })
  mkdirSync(rivalPaths.coversDir, { recursive: true })
  const store = createLocalStore({ paths })
  const rivalStore = createRivalAccountsStore({ paths: rivalPaths })
  const provider = createInspirationMediaProvider({ store, paths, rivalStore, rivalPaths })
  return { home, paths, rivalPaths, store, rivalStore, provider }
}

async function collectBytes(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

describe('omnimux-inspiration inspiration-media provider and managed media resolver', () => {
  it('stats and streams verified video, cover image, and rival post video with range slicing', async () => {
    const { paths, rivalPaths, store, rivalStore, provider } = makeWorkspace()
    const videoBytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]),
      Buffer.from('inspiration-video-payload-bytes-for-range-test'),
    ])
    const videoSha = createHash('sha256').update(videoBytes).digest('hex')
    const videoPath = join(paths.videosDir, 'video_insp_1.mp4')
    writeFileSync(videoPath, videoBytes)

    const coverBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('cover-image-bytes'),
    ])
    const coverSha = createHash('sha256').update(coverBytes).digest('hex')
    const coverPath = join(paths.coversDir, 'cover_insp_1.png')
    writeFileSync(coverPath, coverBytes)

    store.add({
      id: 'insp_1',
      title: 'Demo Inspiration',
      type: 'video',
      local_paths: { video: videoPath, cover: coverPath },
    })

    const videoHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: 'video' }
    const st = await provider.stat(videoHandle)
    assert.equal(st.status, 'ok')
    assert.equal(st.exists, true)
    assert.equal(st.currentSha256, videoSha)
    assert.equal(st.mimeType, 'video/mp4')
    assert.deepEqual(st.canonicalHandle, { ...videoHandle, sha256: videoSha })

    const opened = await provider.open({ ...videoHandle, sha256: videoSha })
    assert.deepEqual(await collectBytes(opened.openRange(4, 15)), videoBytes.subarray(4, 16))

    const coverHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: 'cover' }
    const coverStat = await provider.stat(coverHandle)
    assert.equal(coverStat.status, 'ok')
    assert.equal(coverStat.currentSha256, coverSha)
    assert.equal(coverStat.mimeType, 'image/png')

    const rivalVideoBytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]),
      Buffer.from('rival-video-bytes-012345'),
    ])
    const rivalVideoSha = createHash('sha256').update(rivalVideoBytes).digest('hex')
    const rivalVideoPath = join(rivalPaths.videosDir, 'rival-demo.mp4')
    writeFileSync(rivalVideoPath, rivalVideoBytes)
    const account = rivalStore.addAccount({ platform: 'tiktok', external_id: 'demo_rival', display_name: 'Demo Rival' })
    rivalStore.writePosts(account.id, [{ id: 'post_1', url: 'https://www.tiktok.com/@demo/video/1', video_local_path: rivalVideoPath }])

    const rivalHandle = { v: 1, scope: 'inspiration-media', inspirationId: `rival:${account.id}:post_1`, mediaKey: 'video' }
    const rivalStat = await provider.stat(rivalHandle)
    assert.equal(rivalStat.status, 'ok')
    assert.equal(rivalStat.currentSha256, rivalVideoSha)
    assert.equal(rivalStat.mimeType, 'video/mp4')

    const resolvedRivalPath = resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, rivalVideoPath)
    assert.deepEqual(resolvedRivalPath.ok, true)
    assert.equal(resolvedRivalPath.inspirationId, `rival:${account.id}:post_1`)
    assert.equal(resolvedRivalPath.mediaKey, 'video')
  })

  it('reports digest_mismatch, rejects missing records, SVG active payloads, and symlink escapes', async () => {
    const { home, paths, rivalPaths, store, rivalStore, provider } = makeWorkspace()
    const videoPath = join(paths.videosDir, 'video_mismatch.mp4')
    writeFileSync(videoPath, Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]),
      Buffer.from('actual-bytes'),
    ]))
    store.add({ id: 'insp_m', title: 'Mismatch', type: 'video', local_paths: { video: videoPath } })

    const wrongHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_m', mediaKey: 'video', sha256: '0'.repeat(64) }
    assert.equal((await provider.stat(wrongHandle)).status, 'digest_mismatch')
    await assert.rejects(() => provider.open(wrongHandle), (err) => err.code === 'media-version-mismatch')

    const missingHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_absent', mediaKey: 'video' }
    assert.equal((await provider.stat(missingHandle)).status, 'not_found')
    await assert.rejects(() => provider.open(missingHandle), (err) => err.code === 'media-not-found')

    const svgSpoofPath = join(paths.coversDir, 'spoof.png')
    writeFileSync(svgSpoofPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    store.add({ id: 'insp_svg', title: 'SVG', type: 'image', local_paths: { cover: svgSpoofPath } })
    const svgHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_svg', mediaKey: 'cover' }
    assert.equal((await provider.stat(svgHandle)).status, 'unsupported')
    await assert.rejects(() => provider.open(svgHandle), (err) => err.code === 'unsupported-media')

    const outsidePath = join(home, 'outside.mp4')
    writeFileSync(outsidePath, Buffer.from('outside-secret'))
    const symlinkPath = join(paths.videosDir, 'sym.mp4')
    symlinkSync(outsidePath, symlinkPath)
    store.add({ id: 'insp_sym', title: 'Symlink', type: 'video', local_paths: { video: symlinkPath } })
    const symHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_sym', mediaKey: 'video' }
    assert.equal((await provider.stat(symHandle)).status, 'access_denied')
    await assert.rejects(() => provider.open(symHandle), (err) => err.code === 'access-denied')

    assert.equal(resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, outsidePath).ok, false)
    assert.equal(resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, symlinkPath).ok, false)
  })

  it('resolves @inspiration virtual refs and rejects unregistered files inside mediaDir', () => {
    const { paths, rivalPaths, store, rivalStore } = makeWorkspace()
    const videoPath = join(paths.videosDir, 'video_ref_1.mp4')
    const coverPath = join(paths.coversDir, 'cover_ref_1.jpg')
    const unregisteredPath = join(paths.videosDir, 'orphan.mp4')
    writeFileSync(videoPath, Buffer.from('ref-video'))
    writeFileSync(coverPath, Buffer.from('ref-cover'))
    writeFileSync(unregisteredPath, Buffer.from('orphan'))

    store.add({
      id: 'insp_ref_1',
      title: 'Ref Item',
      type: 'video',
      local_paths: { video: videoPath, cover: coverPath },
    })

    const deps = { store, paths, rivalStore, rivalPaths }
    for (const ref of [
      '@inspiration/insp_ref_1',
      '@inspiration/insp_ref_1.mp4',
      '@inspiration/videos/video_ref_1.mp4',
    ]) {
      const res = resolveInspirationManagedMedia(deps, ref)
      assert.equal(res.ok, true, ref)
      assert.equal(res.inspirationId, 'insp_ref_1')
      assert.equal(res.mediaKey, 'video')
    }
    const coverRes = resolveInspirationManagedMedia(deps, '@inspiration/insp_ref_1/cover')
    assert.equal(coverRes.ok, true)
    assert.equal(coverRes.mediaKey, 'cover')

    const byCoverSubdir = resolveInspirationManagedMedia(deps, '@inspiration/covers/cover_ref_1.jpg')
    assert.equal(byCoverSubdir.ok, true)
    assert.equal(byCoverSubdir.mediaKey, 'cover')

    const byAbs = resolveInspirationManagedMedia(deps, videoPath)
    assert.equal(byAbs.ok, true)
    assert.equal(byAbs.inspirationId, 'insp_ref_1')
    assert.equal(byAbs.mediaKey, 'video')

    assert.equal(resolveInspirationManagedMedia(deps, unregisteredPath).ok, false)
    assert.equal(resolveInspirationManagedMedia(deps, '@inspiration/../escape.mp4').ok, false)
    assert.equal(resolveInspirationManagedMedia(deps, '@inspiration/missing_id').ok, false)
  })

  it('rejects HTML active payloads, ancestor dir symlinks, rival cover/missing/symlink/malformed IDs, and wires DI in apply(ctx)', async () => {
    const { home, paths, rivalPaths, store, rivalStore, provider } = makeWorkspace()

    // HTML active payload with leading comment saved as .jpg
    const htmlSpoofPath = join(paths.coversDir, 'spoof.jpg')
    writeFileSync(htmlSpoofPath, '<!-- harmless comment -->\n<html><script>alert(1)</script></html>')
    store.add({ id: 'insp_html', title: 'HTML', type: 'image', local_paths: { cover: htmlSpoofPath } })
    const htmlHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_html', mediaKey: 'cover' }
    assert.equal((await provider.stat(htmlHandle)).status, 'unsupported')
    await assert.rejects(() => provider.open(htmlHandle), (err) => err.code === 'unsupported-media')

    // Ancestor directory symlink escaping mediaDir
    const outsideSubdir = join(home, 'outside-videos')
    mkdirSync(outsideSubdir, { recursive: true })
    const escapedFile = join(outsideSubdir, 'escaped.mp4')
    writeFileSync(escapedFile, Buffer.from('escaped-video'))
    const symSubdir = join(paths.mediaDir, 'linked_videos')
    symlinkSync(outsideSubdir, symSubdir)
    const viaAncestorSym = join(symSubdir, 'escaped.mp4')
    store.add({ id: 'insp_ancestor', title: 'Ancestor Sym', type: 'video', local_paths: { video: viaAncestorSym } })
    const ancestorHandle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_ancestor', mediaKey: 'video' }
    assert.equal((await provider.stat(ancestorHandle)).status, 'access_denied')
    await assert.rejects(() => provider.open(ancestorHandle), (err) => err.code === 'access-denied')
    assert.equal(resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, viaAncestorSym).ok, false)

    // Rival cover slot, missing rival post, symlinked rival video, and malformed rival ID
    const rivalCoverBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('rival-cover'),
    ])
    const rivalCoverSha = createHash('sha256').update(rivalCoverBytes).digest('hex')
    const rivalCoverPath = join(rivalPaths.coversDir, 'rival-cover.png')
    writeFileSync(rivalCoverPath, rivalCoverBytes)
    const rivalOutside = join(home, 'rival-outside.mp4')
    writeFileSync(rivalOutside, Buffer.from('outside'))
    const rivalSymPath = join(rivalPaths.videosDir, 'rival-sym.mp4')
    symlinkSync(rivalOutside, rivalSymPath)
    const account = rivalStore.addAccount({ platform: 'tiktok', external_id: 'demo_rival_2', display_name: 'Demo Rival 2' })
    rivalStore.writePosts(account.id, [
      { id: 'post_cover', url: 'https://www.tiktok.com/@demo/video/2', cover_local_path: rivalCoverPath },
      { id: 'post_sym', url: 'https://www.tiktok.com/@demo/video/3', video_local_path: rivalSymPath },
    ])

    const rivalCoverStat = await provider.stat({ v: 1, scope: 'inspiration-media', inspirationId: `rival:${account.id}:post_cover`, mediaKey: 'cover' })
    assert.equal(rivalCoverStat.status, 'ok')
    assert.equal(rivalCoverStat.currentSha256, rivalCoverSha)

    const rivalMissingStat = await provider.stat({ v: 1, scope: 'inspiration-media', inspirationId: `rival:${account.id}:missing_post`, mediaKey: 'video' })
    assert.equal(rivalMissingStat.status, 'not_found')

    const rivalSymStat = await provider.stat({ v: 1, scope: 'inspiration-media', inspirationId: `rival:${account.id}:post_sym`, mediaKey: 'video' })
    assert.equal(rivalSymStat.status, 'access_denied')

    assert.equal(resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, 'rival:../bad:post_1').ok, false)

    // Verify apply(ctx) DI wiring for inspirationLibrary and mediaResolver provider
    const prevDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    try {
      const provided = new Map()
      const registeredProviders = []
      const mediaResolverMock = {
        registerProvider(p) {
          registeredProviders.push(p)
          return () => {}
        },
      }
      const mockCtx = {
        provide(name, value) {
          provided.set(name, value)
        },
        inject(deps, cb) {
          if (deps.includes('mediaResolver')) {
            cb({ mediaResolver: mediaResolverMock, get: (n) => (n === 'mediaResolver' ? mediaResolverMock : undefined), effect: (fn) => fn() })
          }
        },
        effect(fn) {
          return fn()
        },
        get() {
          return undefined
        },
        tools: {
          register() {},
          get() { return undefined },
        },
        http: {
          register() { return () => {} },
        },
      }
      applyInspiration(mockCtx)
      const inspLib = provided.get('inspirationLibrary')
      assert.ok(inspLib)
      assert.equal(typeof inspLib.getInspiration, 'function')
      assert.equal(typeof inspLib.resolveManagedMedia, 'function')
      assert.equal(registeredProviders.length, 1)
      assert.equal(registeredProviders[0].scope, 'inspiration-media')
    } finally {
      if (prevDshHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevDshHome
    }
  })

  it('returns not-managed for outside paths when mediaDir does not exist yet while denying dangling symlink roots', () => {
    const home = mkdtempSync(join(tmpdir(), 'omnimux-inspiration-uninit-'))
    temps.push(home)
    const paths = resolveInspirationPaths({ homeDir: home })
    const rivalPaths = resolveRivalPaths({ paths })
    const store = createLocalStore({ paths })
    const rivalStore = createRivalAccountsStore({ paths: rivalPaths })
    const outsideFile = join(home, 'external.mp4')
    writeFileSync(outsideFile, Buffer.from('external'))

    const outsideResolved = resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, outsideFile)
    assert.equal(outsideResolved.ok, false)
    assert.equal(outsideResolved.reason, 'not-managed')
    assert.equal(outsideResolved.message.includes(home), false)

    const insideResolved = resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, join(paths.videosDir, 'missing.mp4'))
    assert.equal(insideResolved.ok, false)
    assert.equal(insideResolved.reason, 'not-managed')

    const brokenRoot = join(home, 'broken-media-root')
    symlinkSync(join(home, 'nonexistent-target'), brokenRoot)
    const brokenResolved = resolveInspirationManagedMedia(
      { store, paths: { ...paths, mediaDir: brokenRoot }, rivalStore, rivalPaths },
      outsideFile,
    )
    assert.equal(brokenResolved.ok, false)
    assert.equal(brokenResolved.reason, 'path-denied')
    assert.equal(brokenResolved.message.includes(home), false)
  })

  it('returns not-managed for outside paths and fails closed for inside paths, virtual refs, and symlink loops when mediaDir is unconfigured, non-directory, or unreadable', async () => {
    const { home, paths, store, rivalStore } = makeWorkspace()
    const videoPath = join(paths.videosDir, 'video_unavail.mp4')
    writeFileSync(videoPath, Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00]),
      Buffer.from('inspiration-unavail-check'),
    ]))
    store.add({
      id: 'insp_unavail',
      title: 'Unavailable Root Check',
      type: 'video',
      local_paths: { video: videoPath },
    })
    const outsideFile = join(home, 'external-outside.mp4')
    writeFileSync(outsideFile, Buffer.from('external'))

    // Root path itself must fail closed with path-denied (not not-managed).
    const normalSelf = resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths: {} }, paths.mediaDir)
    assert.equal(normalSelf.ok, false)
    assert.equal(normalSelf.reason, 'path-denied')
    assert.equal(normalSelf.message, 'inspiration media path must point to a file')
    const missingRoot = join(home, 'missing-insp-root')
    const missingSelf = resolveInspirationManagedMedia({ store, paths: { mediaDir: missingRoot }, rivalStore, rivalPaths: {} }, missingRoot)
    assert.equal(missingSelf.ok, false)
    assert.equal(missingSelf.reason, 'path-denied')
    assert.equal(missingSelf.message, 'inspiration media path must point to a file')
    const symSelfRoot = join(home, 'sym-self-root')
    symlinkSync(paths.mediaDir, symSelfRoot)
    const symSelf = resolveInspirationManagedMedia({ store, paths: { mediaDir: symSelfRoot }, rivalStore, rivalPaths: {} }, symSelfRoot)
    assert.equal(symSelf.ok, false)
    assert.equal(symSelf.reason, 'path-denied')
    assert.equal(symSelf.message, 'symlinked inspiration media root is not allowed')

    // Unconfigured mediaDir (both paths and rivalPaths empty): outside returns not-managed; @inspiration ref fails closed.
    const unconfiguredRaw = resolveInspirationManagedMedia({ store, paths: {}, rivalStore, rivalPaths: {} }, outsideFile)
    assert.equal(unconfiguredRaw.ok, false)
    assert.equal(unconfiguredRaw.reason, 'not-managed')
    assert.equal(unconfiguredRaw.message.includes(home), false)

    const unconfiguredRef = resolveInspirationManagedMedia({ store, paths: {}, rivalStore, rivalPaths: {} }, '@inspiration/insp_unavail')
    assert.equal(unconfiguredRef.ok, false)
    assert.equal(unconfiguredRef.reason, 'path-denied')

    // Non-directory ancestor (ENOTDIR): outside returns not-managed; inside/self raw path, ref, and provider stat/open fail closed.
    const fileAncestor = join(home, 'file-parent')
    writeFileSync(fileAncestor, 'not-a-directory')
    const notDirRoot = join(fileAncestor, 'media')

    const notDirOutside = resolveInspirationManagedMedia({ store, paths: { mediaDir: notDirRoot }, rivalStore, rivalPaths: {} }, outsideFile)
    assert.equal(notDirOutside.ok, false)
    assert.equal(notDirOutside.reason, 'not-managed')
    assert.equal(notDirOutside.message.includes(home), false)

    const notDirInside = resolveInspirationManagedMedia({ store, paths: { mediaDir: notDirRoot }, rivalStore, rivalPaths: {} }, join(notDirRoot, 'item.mp4'))
    assert.equal(notDirInside.ok, false)
    assert.equal(notDirInside.reason, 'path-denied')
    assert.equal(notDirInside.message, 'inspiration media directory unavailable')
    assert.equal(notDirInside.message.includes(home), false)

    const notDirSelf = resolveInspirationManagedMedia({ store, paths: { mediaDir: notDirRoot }, rivalStore, rivalPaths: {} }, notDirRoot)
    assert.equal(notDirSelf.ok, false)
    assert.equal(notDirSelf.reason, 'path-denied')
    assert.equal(notDirSelf.message, 'inspiration media directory unavailable')

    const notDirRef = resolveInspirationManagedMedia({ store, paths: { mediaDir: notDirRoot }, rivalStore, rivalPaths: {} }, '@inspiration/insp_unavail')
    assert.equal(notDirRef.ok, false)
    assert.equal(notDirRef.reason, 'path-denied')

    const handle = { v: 1, scope: 'inspiration-media', inspirationId: 'insp_unavail', mediaKey: 'video' }
    const notDirProvider = createInspirationMediaProvider({ store, paths: { mediaDir: notDirRoot }, rivalStore, rivalPaths: {} })
    assert.equal((await notDirProvider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => notDirProvider.open(handle), (err) => err.code === 'access-denied')

    // Regular file as root itself: outside returns not-managed; inside/self fails closed.
    const fileRoot = join(home, 'media-as-file')
    writeFileSync(fileRoot, 'file-not-dir')

    const fileRootOutside = resolveInspirationManagedMedia({ store, paths: { mediaDir: fileRoot }, rivalStore, rivalPaths: {} }, outsideFile)
    assert.equal(fileRootOutside.ok, false)
    assert.equal(fileRootOutside.reason, 'not-managed')
    assert.equal(fileRootOutside.message.includes(home), false)

    const fileRootInside = resolveInspirationManagedMedia({ store, paths: { mediaDir: fileRoot }, rivalStore, rivalPaths: {} }, join(fileRoot, 'item.mp4'))
    assert.equal(fileRootInside.ok, false)
    assert.equal(fileRootInside.reason, 'path-denied')
    assert.equal(fileRootInside.message, 'inspiration media directory unavailable')
    assert.equal(fileRootInside.message.includes(home), false)

    const fileRootSelf = resolveInspirationManagedMedia({ store, paths: { mediaDir: fileRoot }, rivalStore, rivalPaths: {} }, fileRoot)
    assert.equal(fileRootSelf.ok, false)
    assert.equal(fileRootSelf.reason, 'path-denied')
    assert.equal(fileRootSelf.message, 'inspiration media directory unavailable')

    // Permission-denied parent (EACCES): outside returns not-managed; inside/self and provider stat/open fail closed.
    const lockedParent = join(home, 'locked-parent')
    const lockedRoot = join(lockedParent, 'media')
    mkdirSync(lockedRoot, { recursive: true })
    const isPosixNonRoot = process.platform !== 'win32' && process.getuid?.() !== 0
    if (isPosixNonRoot) {
      chmodSync(lockedParent, 0o000)
      try {
        const lockedOutside = resolveInspirationManagedMedia({ store, paths: { mediaDir: lockedRoot }, rivalStore, rivalPaths: {} }, outsideFile)
        assert.equal(lockedOutside.ok, false)
        assert.equal(lockedOutside.reason, 'not-managed')
        assert.equal(lockedOutside.message.includes(home), false)

        const lockedInside = resolveInspirationManagedMedia({ store, paths: { mediaDir: lockedRoot }, rivalStore, rivalPaths: {} }, join(lockedRoot, 'item.mp4'))
        assert.equal(lockedInside.ok, false)
        assert.equal(lockedInside.reason, 'path-denied')
        assert.equal(lockedInside.message, 'inspiration media directory unavailable')
        assert.equal(lockedInside.message.includes(home), false)

        const lockedSelf = resolveInspirationManagedMedia({ store, paths: { mediaDir: lockedRoot }, rivalStore, rivalPaths: {} }, lockedRoot)
        assert.equal(lockedSelf.ok, false)
        assert.equal(lockedSelf.reason, 'path-denied')
        assert.equal(lockedSelf.message, 'inspiration media directory unavailable')

        const lockedProvider = createInspirationMediaProvider({ store, paths: { mediaDir: lockedRoot }, rivalStore, rivalPaths: {} })
        assert.equal((await lockedProvider.stat(handle)).status, 'access_denied')
        await assert.rejects(() => lockedProvider.open(handle), (err) => err.code === 'access-denied')
      } finally {
        chmodSync(lockedParent, 0o700)
      }
    }

    // Symlink loop (ELOOP) and non-OS symlink pointing to a regular file must still fail closed.
    const loopA = join(home, 'loop-a')
    const loopB = join(home, 'loop-b')
    symlinkSync(loopB, loopA)
    symlinkSync(loopA, loopB)
    const loopResolved = resolveInspirationManagedMedia({ store, paths: { mediaDir: loopA }, rivalStore, rivalPaths: {} }, outsideFile)
    assert.equal(loopResolved.ok, false)
    assert.equal(loopResolved.reason, 'path-denied')
    assert.equal(loopResolved.message.includes(home), false)

    const loopProvider = createInspirationMediaProvider({ store, paths: { mediaDir: loopA }, rivalStore, rivalPaths: {} })
    assert.equal((await loopProvider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => loopProvider.open(handle), (err) => err.code === 'access-denied')

    const symToFile = join(home, 'sym-to-file')
    symlinkSync(fileAncestor, symToFile)
    const symToFileResolved = resolveInspirationManagedMedia({ store, paths: { mediaDir: join(symToFile, 'media') }, rivalStore, rivalPaths: {} }, outsideFile)
    assert.equal(symToFileResolved.ok, false)
    assert.equal(symToFileResolved.reason, 'path-denied')
    assert.equal(symToFileResolved.message.includes(home), false)
  })
})
