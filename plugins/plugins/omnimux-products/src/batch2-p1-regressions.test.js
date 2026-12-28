import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createProductsDispatcher, sendPreview } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { isManagedMediaPath, MAX_PRODUCT_MEDIA_BYTES, sniffProductMediaType } from './local-media-ingest.js'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

const tempDirs = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeEnv(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'omx-products-b2-'))
  tempDirs.push(root)
  const storeDir = join(root, 'store')
  const mediaDir = join(storeDir, 'media')
  const sourceDir = join(root, 'source')
  mkdirSync(mediaDir, { recursive: true })
  mkdirSync(sourceDir, { recursive: true })
  const paths = { trustedRoot: root, dir: storeDir, libraryFile: join(storeDir, 'library.json'), mediaDir }
  const library = createLibraryStore({ paths })
  const dispatcher = createProductsDispatcher({
    library,
    paths,
    picker: opts.picker ?? (async () => ({ paths: [] })),
    importFromUrl: opts.importFromUrl,
  })
  return { root, storeDir, mediaDir, sourceDir, paths, library, dispatcher }
}

describe('batch2-p1 omnimux-products regressions', () => {
  it('stages picked local files into mediaDir, mints med_* IDs, serves draft-media, and protects originals on delete', async () => {
    let heroPath = ''
    const env = makeEnv({
      picker: async () => ({ paths: [heroPath] }),
    })
    heroPath = join(env.sourceDir, 'hero.png')
    writeFileSync(heroPath, VALID_PNG)

    // Unattested stage call must fail closed (403).
    const unattested = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/media/stage',
      body: { paths: [heroPath] },
    })
    assert.equal(unattested.status, 403)
    assert.equal(unattested.body.error, 'path-denied')

    // Pick then stage -> copies into mediaDir and returns med_* id.
    const picked = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/pick',
      body: { kind: 'file' },
    })
    assert.equal(picked.status, 200)
    assert.deepEqual(picked.body.paths, [heroPath])

    const staged = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/media/stage',
      body: { paths: [heroPath] },
    })
    assert.equal(staged.status, 200)
    assert.equal(staged.body.media.length, 1)
    const item = staged.body.media[0]
    assert.match(item.id, /^med_[0-9a-f]{8}$/)
    assert.equal(isManagedMediaPath(item.real_path, realpathSync(env.mediaDir)), true)
    assert.equal(readFileSync(item.real_path).equals(VALID_PNG), true)

    // Draft preview resolves immediately before product save.
    const preview = await env.dispatcher.dispatch({
      method: 'GET',
      url: `/omnimux/products/draft-media/${item.id}`,
    })
    assert.equal(preview.status, 200)
    assert.equal(preview.stream.mime, 'image/png')

    // Create product using staged media, then delete -> only managed copy removed, original stays!
    const created = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Staged Product', media: [item] },
    })
    assert.equal(created.status, 200)
    const productId = created.body.product.id
    const del = await env.dispatcher.dispatch({
      method: 'DELETE',
      url: `/omnimux/products/${productId}`,
    })
    assert.equal(del.status, 200)
    assert.equal(existsSync(item.real_path), false, 'managed copy should be unlinked on delete')
    assert.equal(existsSync(heroPath), true, 'user original must never be deleted')
  })

  it('rejects symlinks, SVG/HTML magic bytes (415), and files exceeding 500 MiB (413)', async () => {
    const env = makeEnv()
    const realTarget = join(env.sourceDir, 'real.png')
    writeFileSync(realTarget, VALID_PNG)
    const linkPath = join(env.sourceDir, 'link.png')
    symlinkSync(realTarget, linkPath)

    const symResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Sym Prod', media: [{ real_path: linkPath }] },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(symResp.status, 400)
    assert.equal(symResp.body.error, 'media-path-invalid')

    const svgPath = join(env.sourceDir, 'bad.svg')
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    assert.equal(sniffProductMediaType(readFileSync(svgPath)), null)
    const svgResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Svg Prod', media: [{ real_path: svgPath }] },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(svgResp.status, 415)
    assert.equal(svgResp.body.error, 'unsupported-media-type')

    const hugePath = join(env.sourceDir, 'huge.png')
    writeFileSync(hugePath, VALID_PNG)
    truncateSync(hugePath, MAX_PRODUCT_MEDIA_BYTES + 1)
    const hugeResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Huge Prod', media: [{ real_path: hugePath }] },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(hugeResp.status, 413)
    assert.equal(hugeResp.body.error, 'media-too-large')
  })

  it('runs non-blocking import-jobs (HTTP 202), self-heals orphaned importing state, and dedupes retry-import', async () => {
    let finishFirst
    let callCount = 0
    const env = makeEnv({
      importFromUrl: () => {
        callCount += 1
        if (callCount === 1) {
          return new Promise((_resolve, reject) => {
            finishFirst = () => reject(new Error('upstream timeout'))
          })
        }
        return Promise.resolve({
          name: 'Imported Bottle',
          selling_points: 'Keeps cold 24h',
          link: 'https://shop.example.com/bottle',
        })
      },
    })

    const created = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/import-jobs',
      body: { url: 'https://shop.example.com/bottle', kind: 'physical' },
    })
    assert.equal(created.status, 202)
    assert.equal(created.body.product.status, 'importing')
    const id = created.body.product.id

    // Concurrent retry while active must dedupe (no second importFromUrl call).
    const deduped = await env.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux/products/${id}/retry-import`,
      body: {},
    })
    assert.equal(deduped.status, 202)
    assert.equal(deduped.body.alreadyRunning, true)
    assert.equal(callCount, 1)

    // Fail first job -> transitions to import_failed with message.
    finishFirst()
    await new Promise((r) => setTimeout(r, 25))
    const failedView = env.library.getView(id)
    assert.equal(failedView.status, 'import_failed')
    assert.match(failedView.import_error, /upstream timeout/)

    // Retry -> completes into active product with extracted fields.
    const retried = await env.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux/products/${id}/retry-import`,
      body: {},
    })
    assert.equal(retried.status, 202)
    assert.equal(retried.body.product.status, 'importing')
    await new Promise((r) => setTimeout(r, 25))
    const completedView = env.library.getView(id)
    assert.equal(completedView.status, 'active')
    assert.equal(completedView.name, 'Imported Bottle')
    assert.equal(completedView.selling_points, 'Keeps cold 24h')

    // Orphaned `importing` entry absent from activeImports must self-heal on GET /state.
    const orphan = env.library.add({ name: 'Orphan Import', status: 'importing', link: 'https://shop.example.com/orphan' })
    const state = await env.dispatcher.dispatch({ method: 'GET', url: '/omnimux/products/state' })
    assert.equal(state.status, 200)
    const healed = state.body.products.find((p) => p.id === orphan.id)
    assert.equal(healed.status, 'import_failed')
    assert.equal(Boolean(healed.import_error), true)

    // Reloading persisted library.json with a stuck `importing` record also self-heals on load.
    const persistedPath = resolve(env.paths.libraryFile)
    const raw = JSON.parse(readFileSync(persistedPath, 'utf8'))
    raw.products.push({
      id: 'prd_dead0001',
      name: 'Crash Stuck',
      handle: 'Crash Stuck',
      kind: 'physical',
      status: 'importing',
      link: 'https://shop.example.com/crash',
      media: [],
      categories: [],
    })
    writeFileSync(persistedPath, JSON.stringify(raw))
    const reloaded = createLibraryStore({ paths: env.paths })
    assert.equal(reloaded.getView('prd_dead0001').status, 'import_failed')
  })

  it('rejects SSRF, private, credentialed, and non-standard-port URLs synchronously on import-jobs and retry-import with 400 invalid-url', async () => {
    let importCalls = 0
    const env = makeEnv({
      importFromUrl: async () => {
        importCalls += 1
        return { name: 'Should Not Run' }
      },
    })
    for (const badUrl of [
      'http://127.0.0.1:8080/a',
      'http://169.254.169.254/latest/meta-data',
      'https://user:pass@example.com:9999/p',
    ]) {
      const resp = await env.dispatcher.dispatch({
        method: 'POST',
        url: '/omnimux/products/import-jobs',
        body: { url: badUrl, kind: 'physical' },
      })
      assert.equal(resp.status, 400, `expected 400 for ${badUrl}`)
      assert.equal(resp.body.error, 'invalid-url', `expected invalid-url for ${badUrl}`)
    }
    assert.equal(env.library.list().length, 0)
    assert.equal(importCalls, 0)

    const existing = env.library.add({
      name: 'Bad Link Product',
      status: 'import_failed',
      link: 'http://127.0.0.1:8080/x',
    })
    const retryResp = await env.dispatcher.dispatch({
      method: 'POST',
      url: `/omnimux/products/${existing.id}/retry-import`,
      body: {},
    })
    assert.equal(retryResp.status, 400)
    assert.equal(retryResp.body.error, 'invalid-url')
    assert.equal(env.library.getView(existing.id).status, 'import_failed')
    assert.equal(importCalls, 0)
  })

  it('enforces path attestation (403 path-denied) on HTTP POST/PUT external paths and rolls back partial /media/stage failures', async () => {
    let pickedPaths = []
    const env = makeEnv({
      picker: async () => ({ paths: pickedPaths }),
    })
    const validPath = join(env.sourceDir, 'attested.png')
    const svgPath = join(env.sourceDir, 'bad.svg')
    writeFileSync(validPath, VALID_PNG)
    writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')

    // Unattested POST must fail 403 without writing files or records.
    const unattestedPost = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Blocked Post', media: [{ real_path: validPath }] },
    })
    assert.equal(unattestedPost.status, 403)
    assert.equal(unattestedPost.body.error, 'path-denied')
    assert.equal(env.library.list().length, 0)
    assert.deepEqual(readdirSync(env.mediaDir), [])

    // Create a clean product, then confirm unattested PUT fails 403 without mutation.
    const clean = env.library.add({ name: 'Existing Prod' })
    const unattestedPut = await env.dispatcher.dispatch({
      method: 'PUT',
      url: `/omnimux/products/${clean.id}`,
      body: { media: [{ real_path: validPath }] },
    })
    assert.equal(unattestedPut.status, 403)
    assert.equal(unattestedPut.body.error, 'path-denied')
    assert.deepEqual(env.library.get(clean.id).media, [])
    assert.deepEqual(readdirSync(env.mediaDir), [])

    // Pick then POST succeeds (200) and consumes the one-shot grant.
    pickedPaths = [validPath]
    const picked = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/pick',
      body: { kind: 'file' },
    })
    assert.equal(picked.status, 200)
    const attestedPost = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Allowed Post', media: [{ real_path: validPath }] },
    })
    assert.equal(attestedPost.status, 200)
    assert.equal(attestedPost.body.product.media.length, 1)
    const managedCopy = attestedPost.body.product.media[0].real_path
    assert.equal(isManagedMediaPath(managedCopy, realpathSync(env.mediaDir)), true)

    // Replaying the same external path without re-picking must fail 403.
    const replayPost = await env.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: { name: 'Replay Post', media: [{ real_path: validPath }] },
    })
    assert.equal(replayPost.status, 403)
    assert.equal(replayPost.body.error, 'path-denied')

    // Partial /media/stage failure ([validPng, badSvg]) must roll back the staged PNG copy.
    const stageEnv = makeEnv({
      picker: async () => ({ paths: [validPath, svgPath] }),
    })
    await stageEnv.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/pick',
      body: { kind: 'file' },
    })
    const partialStage = await stageEnv.dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/media/stage',
      body: { paths: [validPath, svgPath] },
    })
    assert.equal(partialStage.status, 415)
    assert.deepEqual(readdirSync(stageEnv.mediaDir), [])

    // sendPreview must set Cross-Origin-Resource-Policy: same-origin.
    const server = createServer((_req, res) => {
      sendPreview(res, 200, { absolutePath: validPath, mime: 'image/png', size: VALID_PNG.byteLength })
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    try {
      const addr = server.address()
      const resp = await fetch(`http://127.0.0.1:${addr.port}/preview`)
      assert.equal(resp.status, 200)
      assert.equal(resp.headers.get('cross-origin-resource-policy'), 'same-origin')
      await resp.arrayBuffer()
    } finally {
      server.close()
    }
  })
})
