import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createMediaResolver, MediaResolverError, validateMediaHandle } from './media-resolver.js'

const VALID_SHA = 'a'.repeat(64)

describe('mediaResolver seam', () => {
  it('validates all v1 handle scopes and rejects unsafe or malformed handles', () => {
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'project-asset', workspaceId: 'ws_demo', assetId: 'ast_1', rel: 'artifacts/clip.mp4', sha256: VALID_SHA }),
      { v: 1, scope: 'project-asset', workspaceId: 'ws_demo', assetId: 'ast_1', rel: 'artifacts/clip.mp4', sha256: VALID_SHA },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1' }),
      { v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1', subPath: 'sub/clip.mp4' }),
      { v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1', subPath: 'sub/clip.mp4' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'clip-vault', sha256: VALID_SHA, mimeType: 'Video/MP4', size: 1024 }),
      { v: 1, scope: 'clip-vault', sha256: VALID_SHA, mimeType: 'video/mp4', size: 1024 },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'canvas-node', workspaceId: 'ws_demo', nodeId: 'node_1' }),
      { v: 1, scope: 'canvas-node', workspaceId: 'ws_demo', nodeId: 'node_1', outputIndex: 0 },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'inspiration-media', inspirationId: 'insp_1' }),
      { v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: 'video' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'inspiration-media', inspirationId: 'rival:acc_1:post_1', mediaKey: 'cover', sha256: VALID_SHA }),
      { v: 1, scope: 'inspiration-media', inspirationId: 'rival:acc_1:post_1', mediaKey: 'cover', sha256: VALID_SHA },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_1' }),
      { v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_1' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_1', sha256: VALID_SHA }),
      { v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_1', sha256: VALID_SHA },
    )

    for (const bad of [
      null,
      { v: 2, scope: 'project-asset', workspaceId: 'ws_demo', rel: 'artifacts/a.mp4' },
      { v: 1, scope: 'unknown' },
      { v: 1, scope: 'project-asset', workspaceId: 'ws_demo', rel: '../escape.mp4' },
      { v: 1, scope: 'project-asset', workspaceId: 'ws_demo', rel: '/abs/path.mp4' },
      { v: 1, scope: 'project-asset', workspaceId: 'ws_demo', rel: 'artifacts/a.mp4', sha256: 'not-a-sha' },
      { v: 1, scope: 'library-file', libraryAssetId: 'https://evil', fileId: 'file_1' },
      { v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1', subPath: '../escape.mp4' },
      { v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1', subPath: '/abs/path.mp4' },
      { v: 1, scope: 'library-file', libraryAssetId: 'ast_lib', fileId: 'file_1', subPath: 'a\\b.mp4' },
      { v: 1, scope: 'clip-vault', sha256: VALID_SHA, mimeType: 'image/svg+xml', size: 12 },
      { v: 1, scope: 'clip-vault', sha256: VALID_SHA, mimeType: 'video/mp4', size: 0 },
      { v: 1, scope: 'canvas-node', workspaceId: 'bad_ws', nodeId: 'node_1' },
      { v: 1, scope: 'inspiration-media', inspirationId: '' },
      { v: 1, scope: 'inspiration-media', inspirationId: 'https://evil' },
      { v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: '../video' },
      { v: 1, scope: 'product-media', productId: '', mediaId: 'med_1' },
      { v: 1, scope: 'product-media', productId: 'https://evil', mediaId: 'med_1' },
      { v: 1, scope: 'product-media', productId: 'prd_1', mediaId: '' },
      { v: 1, scope: 'product-media', productId: 'prd_1', mediaId: '../med_1' },
    ]) {
      assert.throws(() => validateMediaHandle(bad), (err) => err instanceof MediaResolverError && err.code === 'invalid-media-handle')
    }
  })

  it('dispatches stat/open to registered scope providers and fails with needs-provider when absent', async () => {
    const resolver = createMediaResolver()
    const handle = { v: 1, scope: 'library-file', libraryAssetId: 'ast_1', fileId: 'file_1', sha256: VALID_SHA }

    await assert.rejects(
      () => resolver.stat(handle, { sessionId: 's1' }),
      (err) => err instanceof MediaResolverError && err.code === 'needs-provider',
    )

    const calls = []
    const disposeFirst = resolver.registerProvider({
      scope: 'library-file',
      async stat(h, auth) { calls.push(['stat', h, auth]); return { status: 'ok', exists: true, currentSha256: VALID_SHA } },
      async open(h, auth) { calls.push(['open', h, auth]); return { canonicalHandle: h, sha256: VALID_SHA, size: 4, mimeType: 'video/mp4', displayName: 'a.mp4', openRange: async function* () { yield Buffer.from('test') } } },
    })
    assert.equal(resolver.hasProvider('library-file'), true)
    assert.deepEqual(resolver.scopes(), ['library-file'])

    const st = await resolver.stat(handle, { sessionId: 's1' })
    assert.equal(st.status, 'ok')
    const stream = await resolver.open(handle, { sessionId: 's1' })
    assert.equal(stream.sha256, VALID_SHA)
    assert.equal(calls.length, 2)

    // Replacing a provider must not be accidentally torn down by an older disposer.
    const disposeSecond = resolver.registerProvider({
      scope: 'library-file',
      async stat() { return { status: 'not_found', exists: false } },
      async open() { throw new MediaResolverError('media-not-found', 'missing') },
    })
    disposeFirst()
    assert.equal(resolver.hasProvider('library-file'), true)
    assert.equal((await resolver.stat(handle)).status, 'not_found')

    disposeSecond()
    assert.equal(resolver.hasProvider('library-file'), false)
  })

  it('validates all 6 new managed scopes and rejects invalid buckets, categories, or traversal paths', () => {
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'clip-output', category: 'exports', rel: 'jobs/1/video.mp4', sha256: VALID_SHA }),
      { v: 1, scope: 'clip-output', category: 'exports', rel: 'jobs/1/video.mp4', sha256: VALID_SHA },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'workflow-media', rel: 'videos/shot.mp4' }),
      { v: 1, scope: 'workflow-media', rel: 'videos/shot.mp4' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'influencer-media', bucket: 'outputs', rel: 'handoff.png' }),
      { v: 1, scope: 'influencer-media', bucket: 'outputs', rel: 'handoff.png' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'tiktok-selection-media', rel: 'p_1/img_1.png' }),
      { v: 1, scope: 'tiktok-selection-media', rel: 'p_1/img_1.png' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'social-media', bucket: 'evidence', rel: 'ev_12345678.png' }),
      { v: 1, scope: 'social-media', bucket: 'evidence', rel: 'ev_12345678.png' },
    )
    assert.deepEqual(
      validateMediaHandle({ v: 1, scope: 'hub-generation', rel: 'refs/abc.png' }),
      { v: 1, scope: 'hub-generation', rel: 'refs/abc.png' },
    )

    for (const bad of [
      { v: 1, scope: 'clip-output', category: 'tmp', rel: 'a.mp4' },
      { v: 1, scope: 'clip-output', category: 'exports', rel: '../secret.mp4' },
      { v: 1, scope: 'workflow-media', rel: '/abs/video.mp4' },
      { v: 1, scope: 'influencer-media', bucket: 'secrets', rel: 'a.png' },
      { v: 1, scope: 'tiktok-selection-media', rel: 'a\\b.png' },
      { v: 1, scope: 'social-media', bucket: 'cache', rel: 'a.png' },
      { v: 1, scope: 'hub-generation', rel: '' },
    ]) {
      assert.throws(() => validateMediaHandle(bad), (err) => err instanceof MediaResolverError && err.code === 'invalid-media-handle')
    }
  })

  it('resolveReference routes all virtual-ref dialects and never returns ok:true for unmanaged host paths', async () => {
    const resolver = createMediaResolver()
    const seen = []

    resolver.registerProvider({
      scope: 'inspiration-media',
      async stat() { return { status: 'not_found', exists: false } },
      async open() { throw new MediaResolverError('media-not-found', 'missing') },
      async resolveRef(ref) {
        seen.push(['inspiration', ref])
        return { ok: true, handle: { v: 1, scope: 'inspiration-media', inspirationId: 'insp_1', mediaKey: 'video' }, path: '/managed/insp_1.mp4', displayName: 'insp_1.mp4' }
      },
    })
    resolver.registerProvider({
      scope: 'library-file',
      async stat() { return { status: 'not_found', exists: false } },
      async open() { throw new MediaResolverError('media-not-found', 'missing') },
      async resolveRef(ref) {
        seen.push(['asset', ref])
        return { ok: true, handle: { v: 1, scope: 'library-file', libraryAssetId: 'ast_1', fileId: 'fil_1' }, path: '/managed/hero.png', displayName: 'hero.png' }
      },
    })
    resolver.registerProvider({
      scope: 'product-media',
      async stat() { return { status: 'not_found', exists: false } },
      async open() { throw new MediaResolverError('media-not-found', 'missing') },
      async resolveRef(ref) {
        seen.push(['product', ref])
        return { ok: true, handle: { v: 1, scope: 'product-media', productId: 'prd_1', mediaId: 'med_1' }, path: '/managed/prod.jpg', displayName: 'prod.jpg' }
      },
    })
    resolver.registerProvider({
      scope: 'hub-generation',
      async stat() { return { status: 'not_found', exists: false } },
      async open() { throw new MediaResolverError('media-not-found', 'missing') },
      async resolvePath(candidate) {
        if (candidate === '/managed/gen/out.png') {
          return { ok: true, handle: { v: 1, scope: 'hub-generation', rel: 'out.png' }, path: '/managed/gen/out.png', mimeType: 'image/png', displayName: 'out.png' }
        }
        return { ok: false, reason: 'not-managed', message: 'not managed' }
      },
    })

    for (const ref of [
      '@inspiration/insp_1.mp4',
      'rival:acc_1:post_2',
      '@materials/trending/t_1.mp4',
      '@asset/ast_1',
      '@assets/ast_1',
      '@角色/林晓',
      'asset:ast_1',
      '@product/prd_1',
      '@products/prd_1.json',
      '@产品/降噪耳机',
      '@materials/products/prd_1.prd',
    ]) {
      const res = await resolver.resolveReference(ref)
      assert.equal(res.ok, true, `expected ${ref} to resolve`)
      assert.equal(typeof res.path, 'string')
    }
    assert.equal(seen.length, 11)

    const managedLocal = await resolver.resolveReference('@"/managed/gen/out.png"')
    assert.equal(managedLocal.ok, true)
    assert.equal(managedLocal.scope, 'hub-generation')
    assert.equal(managedLocal.path, '/managed/gen/out.png')

    const unmanagedLocal = await resolver.resolveReference('@"/tmp/unmanaged-user-file.mp4"')
    assert.equal(unmanagedLocal.ok, false)
    assert.equal(unmanagedLocal.reason, 'not-managed')
    assert.equal(unmanagedLocal.unwrappedPath, '/tmp/unmanaged-user-file.mp4')

    const badRef = await resolver.resolveReference('')
    assert.equal(badRef.ok, false)
    assert.equal(badRef.reason, 'invalid-ref')
  })
})
