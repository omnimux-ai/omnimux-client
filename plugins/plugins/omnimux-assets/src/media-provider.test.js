import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createLibraryStore } from './library.js'
import { createLibraryMediaProvider } from './media-provider.js'
import { resolveAssetManagedMedia, verifyContainedVaultFile } from './resolve-local-video.js'
import { resolveAssetsPaths } from './paths.js'

const temps = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})

function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-assets-media-provider-'))
  temps.push(dir)
  const paths = resolveAssetsPaths({ homeDir: dir })
  const library = createLibraryStore({ paths })
  return { dir, paths, library, provider: createLibraryMediaProvider({ library, paths }) }
}

async function collectBytes(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

describe('omnimux-assets library-file media provider', () => {
  it('stats and streams verified video, audio, and raster image files with exact range slicing', async () => {
    const { dir, library, provider } = makeWorkspace()
    const payload = Buffer.concat([
      Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
      Buffer.from('fake-mp3-audio-bytes-for-range-check'),
    ])
    const expectedSha = createHash('sha256').update(payload).digest('hex')
    const sourcePath = join(dir, 'bgm.mp3')
    writeFileSync(sourcePath, payload)

    const asset = await library.add({
      name: 'Demo BGM',
      type: 'custom',
      files: [{ real_path: sourcePath, original_name: 'bgm.mp3' }],
    })
    const fileId = asset.files[0].id
    const handle = { v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId }

    const st = await provider.stat(handle)
    assert.equal(st.status, 'ok')
    assert.equal(st.exists, true)
    assert.equal(st.currentSha256, expectedSha)
    assert.equal(st.mimeType, 'audio/mpeg')
    assert.deepEqual(st.canonicalHandle, { ...handle, sha256: expectedSha })

    const opened = await provider.open({ ...handle, sha256: expectedSha })
    assert.equal(opened.sha256, expectedSha)
    assert.equal(opened.size, payload.length)
    assert.deepEqual(await collectBytes(opened.openRange(5, 13)), payload.subarray(5, 14))
  })

  it('reports digest_mismatch and refuses open when requested sha256 differs from bytes on disk', async () => {
    const { dir, library, provider } = makeWorkspace()
    const sourcePath = join(dir, 'frame.png')
    writeFileSync(sourcePath, Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('0123456789'),
    ]))
    const asset = await library.add({
      name: 'Hero Frame',
      type: 'scene',
      files: [{ real_path: sourcePath, original_name: 'frame.png' }],
    })
    const fileId = asset.files[0].id
    const wrongHandle = { v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId, sha256: '0'.repeat(64) }

    const st = await provider.stat(wrongHandle)
    assert.equal(st.status, 'digest_mismatch')
    assert.equal(st.exists, true)
    await assert.rejects(() => provider.open(wrongHandle), (err) => err.code === 'media-version-mismatch')
  })

  it('rejects SVG files and deleted or missing assets', async () => {
    const { dir, library, provider } = makeWorkspace()
    const svgPath = join(dir, 'vector.svg')
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    const svgAsset = await library.add({
      name: 'Vector Icon',
      type: 'prop',
      files: [{ real_path: svgPath, original_name: 'vector.svg' }],
    })
    const svgHandle = { v: 1, scope: 'library-file', libraryAssetId: svgAsset.id, fileId: svgAsset.files[0].id }
    assert.equal((await provider.stat(svgHandle)).status, 'unsupported')
    await assert.rejects(() => provider.open(svgHandle), (err) => err.code === 'unsupported-media')

    const missingHandle = { v: 1, scope: 'library-file', libraryAssetId: 'ast_missing', fileId: 'f_missing' }
    assert.equal((await provider.stat(missingHandle)).status, 'not_found')
    await assert.rejects(() => provider.open(missingHandle), (err) => err.code === 'media-not-found')
  })

  it('resolves @asset/@assets virtual refs and registered vault paths while rejecting outside, unregistered, and symlink paths', async () => {
    const { dir, paths, library } = makeWorkspace()
    const videoSrc = join(dir, 'hero.mp4')
    writeFileSync(videoSrc, Buffer.from('asset-hero-video-bytes'))
    const asset = await library.add({
      name: 'Hero Video Asset',
      type: 'scene',
      files: [{ real_path: videoSrc, original_name: 'hero.mp4' }],
    })
    const vaultFilePath = asset.files[0].real_path
    const deps = { library, paths }

    for (const ref of [
      `@asset/${asset.id}`,
      `@asset/${asset.id}.mp4`,
      `@assets/imported/${asset.id}/hero.mp4`,
      vaultFilePath,
    ]) {
      const res = resolveAssetManagedMedia(deps, ref)
      assert.equal(res.ok, true, ref)
      assert.equal(res.libraryAssetId, asset.id)
      assert.equal(res.fileId, asset.files[0].id)
    }

    const unregisteredPath = join(paths.dir, 'unregistered.mp4')
    writeFileSync(unregisteredPath, Buffer.from('unregistered'))
    const symPath = join(paths.dir, 'sym.mp4')
    symlinkSync(videoSrc, symPath)

    assert.equal(resolveAssetManagedMedia(deps, videoSrc).ok, false)
    assert.equal(resolveAssetManagedMedia(deps, unregisteredPath).ok, false)
    assert.equal(resolveAssetManagedMedia(deps, symPath).ok, false)
    assert.equal(resolveAssetManagedMedia(deps, '@asset/../escape.mp4').ok, false)
    assert.equal(resolveAssetManagedMedia(deps, '@asset/ast_missing').ok, false)
  })

  it('denies symlink escape for an existing registered asset in both resolveAssetManagedMedia and createLibraryMediaProvider', async () => {
    const { dir, paths, library, provider } = makeWorkspace()
    const videoSrc = join(dir, 'orig.mp4')
    const outsideTarget = join(dir, 'outside-secret.mp4')
    writeFileSync(videoSrc, Buffer.from('original-asset-bytes'))
    writeFileSync(outsideTarget, Buffer.from('outside-secret-bytes'))
    const asset = await library.add({
      name: 'Symlink Target Asset',
      type: 'scene',
      files: [{ real_path: videoSrc, original_name: 'orig.mp4' }],
    })
    const fileId = asset.files[0].id
    const vaultFilePath = asset.files[0].real_path
    unlinkSync(vaultFilePath)
    symlinkSync(outsideTarget, vaultFilePath)

    const resolved = resolveAssetManagedMedia({ library, paths }, `@asset/${asset.id}`)
    assert.equal(resolved.ok, false)
    assert.equal(resolved.reason, 'path-denied')

    const handle = { v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId }
    assert.equal((await provider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => provider.open(handle), (err) => err.code === 'access-denied')
  })

  it('returns not-managed for outside paths and no-local-media for inside paths when vault dir does not exist yet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-assets-uninit-'))
    temps.push(dir)
    const paths = resolveAssetsPaths({ homeDir: dir })
    const library = createLibraryStore({ paths })
    const outsideFile = join(dir, 'external.mp4')
    writeFileSync(outsideFile, Buffer.from('external-video'))
    const insideFile = join(paths.dir, 'missing.mp4')

    const outsideCheck = verifyContainedVaultFile(outsideFile, paths.dir)
    assert.equal(outsideCheck.ok, false)
    assert.equal(outsideCheck.reason, 'not-managed')
    assert.equal(outsideCheck.message.includes(dir), false)

    const outsideResolved = resolveAssetManagedMedia({ library, paths }, outsideFile)
    assert.equal(outsideResolved.ok, false)
    assert.equal(outsideResolved.reason, 'not-managed')
    assert.equal(outsideResolved.message.includes(dir), false)

    const insideCheck = verifyContainedVaultFile(insideFile, paths.dir)
    assert.equal(insideCheck.ok, false)
    assert.equal(insideCheck.reason, 'no-local-media')

    const brokenRoot = join(dir, 'broken-vault-root')
    symlinkSync(join(dir, 'nonexistent-target'), brokenRoot)
    const brokenCheck = verifyContainedVaultFile(outsideFile, brokenRoot)
    assert.equal(brokenCheck.ok, false)
    assert.equal(brokenCheck.reason, 'path-denied')
    assert.equal(brokenCheck.message.includes(dir), false)

    const brokenResolved = resolveAssetManagedMedia({ library, paths: { ...paths, dir: brokenRoot } }, outsideFile)
    assert.equal(brokenResolved.ok, false)
    assert.equal(brokenResolved.reason, 'path-denied')
  })

  it('returns not-managed for outside paths and fails closed for inside paths, virtual refs, and symlink loops when vault dir is unconfigured, non-directory, or unreadable', async () => {
    const { dir, paths, library } = makeWorkspace()
    const videoSrc = join(dir, 'asset-src.mp4')
    writeFileSync(videoSrc, Buffer.from('asset-source-bytes'))
    const asset = await library.add({
      name: 'Unavailable Vault Check',
      type: 'scene',
      files: [{ real_path: videoSrc, original_name: 'asset-src.mp4' }],
    })
    const fileId = asset.files[0].id
    const handle = { v: 1, scope: 'library-file', libraryAssetId: asset.id, fileId }
    const outsideFile = join(dir, 'external-outside.mp4')
    writeFileSync(outsideFile, Buffer.from('external-video'))

    // Root path itself must fail closed with path-denied (not not-managed).
    const normalSelf = verifyContainedVaultFile(paths.dir, paths.dir)
    assert.equal(normalSelf.ok, false)
    assert.equal(normalSelf.reason, 'path-denied')
    assert.equal(normalSelf.message, 'asset media path must point to a file')
    const missingRoot = join(dir, 'missing-vault-root')
    const missingSelf = verifyContainedVaultFile(missingRoot, missingRoot)
    assert.equal(missingSelf.ok, false)
    assert.equal(missingSelf.reason, 'path-denied')
    assert.equal(missingSelf.message, 'asset media path must point to a file')
    const symSelfRoot = join(dir, 'sym-self-root')
    symlinkSync(paths.dir, symSelfRoot)
    const symSelf = verifyContainedVaultFile(symSelfRoot, symSelfRoot)
    assert.equal(symSelf.ok, false)
    assert.equal(symSelf.reason, 'path-denied')
    assert.equal(symSelf.message, 'symlinked asset vault root is not allowed')

    // Unconfigured vault dir: outside raw path returns not-managed; explicit @asset and artifact refs fail closed.
    const unconfiguredCheck = verifyContainedVaultFile(outsideFile, '')
    assert.equal(unconfiguredCheck.ok, false)
    assert.equal(unconfiguredCheck.reason, 'not-managed')
    assert.equal(unconfiguredCheck.message.includes(dir), false)

    const unconfiguredRaw = resolveAssetManagedMedia({ library, paths: {} }, outsideFile)
    assert.equal(unconfiguredRaw.ok, false)
    assert.equal(unconfiguredRaw.reason, 'not-managed')
    assert.equal(unconfiguredRaw.message.includes(dir), false)

    const unconfiguredAssetRef = resolveAssetManagedMedia({ library, paths: {} }, `@asset/${asset.id}`)
    assert.equal(unconfiguredAssetRef.ok, false)
    assert.equal(unconfiguredAssetRef.reason, 'path-denied')

    const stubArtifacts = {
      get: (id) => (id === 'art_unavail1' ? { id: 'art_unavail1', content_ref: 'artifacts/demo.mp4', title: 'demo' } : null),
    }
    const unconfiguredArtRef = resolveAssetManagedMedia({ library, artifacts: stubArtifacts, paths: {} }, '@asset/art_unavail1')
    assert.equal(unconfiguredArtRef.ok, false)
    assert.equal(unconfiguredArtRef.reason, 'path-denied')

    // Non-directory ancestor (ENOTDIR): outside returns not-managed; inside/self, @asset ref, and provider stat/open fail closed.
    const fileAncestor = join(dir, 'file-parent')
    writeFileSync(fileAncestor, 'not-a-directory')
    const notDirRoot = join(fileAncestor, 'assets')

    const notDirOutside = verifyContainedVaultFile(outsideFile, notDirRoot)
    assert.equal(notDirOutside.ok, false)
    assert.equal(notDirOutside.reason, 'not-managed')
    assert.equal(notDirOutside.message.includes(dir), false)

    const notDirResolved = resolveAssetManagedMedia({ library, paths: { dir: notDirRoot } }, outsideFile)
    assert.equal(notDirResolved.ok, false)
    assert.equal(notDirResolved.reason, 'not-managed')
    assert.equal(notDirResolved.message.includes(dir), false)

    const notDirInside = verifyContainedVaultFile(join(notDirRoot, 'item.mp4'), notDirRoot)
    assert.equal(notDirInside.ok, false)
    assert.equal(notDirInside.reason, 'path-denied')
    assert.equal(notDirInside.message, 'asset vault directory unavailable')
    assert.equal(notDirInside.message.includes(dir), false)

    const notDirSelf = verifyContainedVaultFile(notDirRoot, notDirRoot)
    assert.equal(notDirSelf.ok, false)
    assert.equal(notDirSelf.reason, 'path-denied')
    assert.equal(notDirSelf.message, 'asset vault directory unavailable')

    const notDirRef = resolveAssetManagedMedia({ library, paths: { dir: notDirRoot } }, `@asset/${asset.id}`)
    assert.equal(notDirRef.ok, false)
    assert.equal(notDirRef.reason, 'path-denied')

    const notDirProvider = createLibraryMediaProvider({ library, paths: { dir: notDirRoot } })
    assert.equal((await notDirProvider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => notDirProvider.open(handle), (err) => err.code === 'access-denied')

    // Regular file as root itself: outside returns not-managed; inside/self fails closed.
    const fileRoot = join(dir, 'vault-as-file')
    writeFileSync(fileRoot, 'file-not-dir')

    const fileRootOutside = verifyContainedVaultFile(outsideFile, fileRoot)
    assert.equal(fileRootOutside.ok, false)
    assert.equal(fileRootOutside.reason, 'not-managed')
    assert.equal(fileRootOutside.message.includes(dir), false)

    const fileRootInside = verifyContainedVaultFile(join(fileRoot, 'item.mp4'), fileRoot)
    assert.equal(fileRootInside.ok, false)
    assert.equal(fileRootInside.reason, 'path-denied')
    assert.equal(fileRootInside.message, 'asset vault directory unavailable')
    assert.equal(fileRootInside.message.includes(dir), false)

    const fileRootSelf = verifyContainedVaultFile(fileRoot, fileRoot)
    assert.equal(fileRootSelf.ok, false)
    assert.equal(fileRootSelf.reason, 'path-denied')
    assert.equal(fileRootSelf.message, 'asset vault directory unavailable')

    // Permission-denied parent (EACCES): outside returns not-managed; inside/self and provider stat/open fail closed.
    const lockedParent = join(dir, 'locked-parent')
    const lockedRoot = join(lockedParent, 'assets')
    mkdirSync(lockedRoot, { recursive: true })
    const isPosixNonRoot = process.platform !== 'win32' && process.getuid?.() !== 0
    if (isPosixNonRoot) {
      chmodSync(lockedParent, 0o000)
      try {
        const lockedOutside = verifyContainedVaultFile(outsideFile, lockedRoot)
        assert.equal(lockedOutside.ok, false)
        assert.equal(lockedOutside.reason, 'not-managed')
        assert.equal(lockedOutside.message.includes(dir), false)

        const lockedResolved = resolveAssetManagedMedia({ library, paths: { dir: lockedRoot } }, outsideFile)
        assert.equal(lockedResolved.ok, false)
        assert.equal(lockedResolved.reason, 'not-managed')
        assert.equal(lockedResolved.message.includes(dir), false)

        const lockedInside = verifyContainedVaultFile(join(lockedRoot, 'item.mp4'), lockedRoot)
        assert.equal(lockedInside.ok, false)
        assert.equal(lockedInside.reason, 'path-denied')
        assert.equal(lockedInside.message, 'asset vault directory unavailable')
        assert.equal(lockedInside.message.includes(dir), false)

        const lockedSelf = verifyContainedVaultFile(lockedRoot, lockedRoot)
        assert.equal(lockedSelf.ok, false)
        assert.equal(lockedSelf.reason, 'path-denied')
        assert.equal(lockedSelf.message, 'asset vault directory unavailable')

        const lockedProvider = createLibraryMediaProvider({ library, paths: { dir: lockedRoot } })
        assert.equal((await lockedProvider.stat(handle)).status, 'access_denied')
        await assert.rejects(() => lockedProvider.open(handle), (err) => err.code === 'access-denied')
      } finally {
        chmodSync(lockedParent, 0o700)
      }
    }

    // Symlink loop (ELOOP) and non-OS symlink pointing to a regular file must still fail closed.
    const loopA = join(dir, 'loop-a')
    const loopB = join(dir, 'loop-b')
    symlinkSync(loopB, loopA)
    symlinkSync(loopA, loopB)
    const loopCheck = verifyContainedVaultFile(outsideFile, loopA)
    assert.equal(loopCheck.ok, false)
    assert.equal(loopCheck.reason, 'path-denied')
    assert.equal(loopCheck.message.includes(dir), false)

    const loopProvider = createLibraryMediaProvider({ library, paths: { dir: loopA } })
    assert.equal((await loopProvider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => loopProvider.open(handle), (err) => err.code === 'access-denied')

    const symToFile = join(dir, 'sym-to-file')
    symlinkSync(fileAncestor, symToFile)
    const symToFileCheck = verifyContainedVaultFile(outsideFile, join(symToFile, 'assets'))
    assert.equal(symToFileCheck.ok, false)
    assert.equal(symToFileCheck.reason, 'path-denied')
    assert.equal(symToFileCheck.message.includes(dir), false)
  })
})
