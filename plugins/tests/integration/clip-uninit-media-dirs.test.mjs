import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createMediaResolver } from '../../plugins/omnimux/src/host/media-resolver.js'
import { createLibraryStore as createAssetsLibraryStore } from '../../plugins/omnimux-assets/src/library.js'
import { createLibraryMediaProvider } from '../../plugins/omnimux-assets/src/media-provider.js'
import { resolveAssetsPaths } from '../../plugins/omnimux-assets/src/paths.js'
import { resolveAuthorizedMediaDigest } from '../../plugins/omnimux-clip/src/media/resolveToolMedia.js'
import { createLocalStore as createInspirationLocalStore } from '../../plugins/omnimux-inspiration/src/local-store.js'
import { createInspirationMediaProvider } from '../../plugins/omnimux-inspiration/src/media-provider.js'
import { resolveInspirationPaths } from '../../plugins/omnimux-inspiration/src/paths.js'
import { createRivalAccountsStore } from '../../plugins/omnimux-inspiration/src/rival/rival-accounts-store.js'
import { resolveRivalPaths } from '../../plugins/omnimux-inspiration/src/rival/rival-paths.js'
import { createLibraryStore as createProductsLibraryStore } from '../../plugins/omnimux-products/src/library.js'
import { createProductMediaProvider } from '../../plugins/omnimux-products/src/media-provider.js'
import { resolveProductsPaths } from '../../plugins/omnimux-products/src/paths.js'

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

test('uninitialized managed media dirs do not poison mediaResolver or block user-referenced local media', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clip-uninit-hub-')))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'clip-uninit-cwd-')))
  const external = realpathSync(mkdtempSync(join(tmpdir(), 'clip-uninit-ext-')))
  t.after(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
    rmSync(external, { recursive: true, force: true })
  })

  const extImg = join(external, 'user-ref.png')
  writeFileSync(extImg, PNG)
  const unmentionedImg = join(external, 'unmentioned.png')
  writeFileSync(unmentionedImg, PNG)

  const prodPaths = resolveProductsPaths({ homeDir: home })
  const inspPaths = resolveInspirationPaths({ homeDir: home })
  const rivalPaths = resolveRivalPaths({ paths: inspPaths })
  const assetsPaths = resolveAssetsPaths({ homeDir: home })

  const resolver = createMediaResolver()
  resolver.registerProvider(createProductMediaProvider({ library: createProductsLibraryStore({ paths: prodPaths }), paths: prodPaths }))
  resolver.registerProvider(createInspirationMediaProvider({
    store: createInspirationLocalStore({ paths: inspPaths }),
    paths: inspPaths,
    rivalStore: createRivalAccountsStore({ paths: rivalPaths }),
    rivalPaths,
  }))
  resolver.registerProvider(createLibraryMediaProvider({ library: createAssetsLibraryStore({ paths: assetsPaths }), paths: assetsPaths }))

  const fakeSession = {
    deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: `Use ${extImg}` }],
  }
  const fakeStore = {
    load: () => ({ project: { mediaLibrary: { items: [] } } }),
  }

  // User-mentioned local file succeeds even though products/inspiration/assets dirs do not exist yet.
  const out = await resolveAuthorizedMediaDigest(
    { path: extImg },
    { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => resolver },
  )
  assert.equal(out.displayName, 'user-ref.png')
  assert.match(out.sha256, /^[a-f0-9]{64}$/)

  // Unmentioned external file is still rejected with path-denied and no host path leak.
  await assert.rejects(
    () => resolveAuthorizedMediaDigest(
      { path: unmentionedImg },
      { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => resolver },
    ),
    (err) => err.code === 'path-denied' && !err.message.includes(external) && !err.message.includes(home),
  )

  // Dangling symlink root on a registered provider must still deny access with path-denied.
  const brokenRoot = join(home, 'broken-products-media')
  symlinkSync(join(home, 'does-not-exist'), brokenRoot)
  const poisonedResolver = createMediaResolver()
  poisonedResolver.registerProvider(createProductMediaProvider({
    library: createProductsLibraryStore({ paths: prodPaths }),
    paths: { ...prodPaths, mediaDir: brokenRoot },
  }))
  await assert.rejects(
    () => resolveAuthorizedMediaDigest(
      { path: extImg },
      { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => poisonedResolver },
    ),
    (err) => err.code === 'path-denied' && !err.message.includes(home),
  )
})

test('unavailable or unconfigured provider roots do not poison mediaResolver while symlink loops still deny access', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'clip-unavail-hub-')))
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'clip-unavail-cwd-')))
  const external = realpathSync(mkdtempSync(join(tmpdir(), 'clip-unavail-ext-')))
  const lockedParent = join(home, 'locked-assets-parent')
  t.after(() => {
    try {
      chmodSync(lockedParent, 0o700)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    rmSync(home, { recursive: true, force: true })
    rmSync(cwd, { recursive: true, force: true })
    rmSync(external, { recursive: true, force: true })
  })

  const extImg = join(external, 'user-ref.png')
  writeFileSync(extImg, PNG)
  const unmentionedImg = join(external, 'unmentioned.png')
  writeFileSync(unmentionedImg, PNG)

  const fileAncestor = join(home, 'file-parent')
  writeFileSync(fileAncestor, 'not-a-directory')
  const prodNotDirPaths = { mediaDir: join(fileAncestor, 'products-media') }

  const lockedAssetsDir = join(lockedParent, 'assets')
  mkdirSync(lockedAssetsDir, { recursive: true })
  const prodPaths = resolveProductsPaths({ homeDir: home })
  const inspPaths = resolveInspirationPaths({ homeDir: home })
  const rivalPaths = resolveRivalPaths({ paths: inspPaths })
  const assetsPaths = resolveAssetsPaths({ homeDir: home })

  const isPosixNonRoot = process.platform !== 'win32' && process.getuid?.() !== 0
  if (isPosixNonRoot) {
    chmodSync(lockedParent, 0o000)
  }

  try {
    const resolver = createMediaResolver()
    resolver.registerProvider(createProductMediaProvider({
      library: createProductsLibraryStore({ paths: prodPaths }),
      paths: prodNotDirPaths,
    }))
    resolver.registerProvider(createInspirationMediaProvider({
      store: createInspirationLocalStore({ paths: inspPaths }),
      paths: {},
      rivalStore: createRivalAccountsStore({ paths: rivalPaths }),
      rivalPaths: {},
    }))
    resolver.registerProvider(createLibraryMediaProvider({
      library: createAssetsLibraryStore({ paths: assetsPaths }),
      paths: isPosixNonRoot ? { dir: lockedAssetsDir } : { dir: join(fileAncestor, 'assets') },
    }))

    const fakeSession = {
      deriveMessages: () => [{ role: 'user', source: { kind: 'user' }, content: `Use ${extImg}` }],
    }
    const fakeStore = {
      load: () => ({ project: { mediaLibrary: { items: [] } } }),
    }

    const out = await resolveAuthorizedMediaDigest(
      { path: extImg },
      { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => resolver },
    )
    assert.equal(out.displayName, 'user-ref.png')
    assert.match(out.sha256, /^[a-f0-9]{64}$/)

    await assert.rejects(
      () => resolveAuthorizedMediaDigest(
        { path: unmentionedImg },
        { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => resolver },
      ),
      (err) => err.code === 'path-denied' && !err.message.includes(external) && !err.message.includes(home),
    )

    const loopA = join(home, 'loop-a')
    const loopB = join(home, 'loop-b')
    symlinkSync(loopB, loopA)
    symlinkSync(loopA, loopB)
    const loopResolver = createMediaResolver()
    loopResolver.registerProvider(createProductMediaProvider({
      library: createProductsLibraryStore({ paths: prodPaths }),
      paths: { mediaDir: loopA },
    }))
    await assert.rejects(
      () => resolveAuthorizedMediaDigest(
        { path: extImg },
        { store: fakeStore, cwd, sessionId: 's1', session: fakeSession, getMediaResolver: () => loopResolver },
      ),
      (err) => err.code === 'path-denied' && !err.message.includes(home),
    )
  } finally {
    if (isPosixNonRoot) {
      chmodSync(lockedParent, 0o700)
    }
  }
})
